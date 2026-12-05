// The review of Batch 27, B27-1: the window tells the app of a web picture
// before it draws it, and counts it as told only when the app took it. One
// the app turned down (it waited in another document open then, or the
// records couldn't be read) is asked again the next time it's drawn, so it
// loads once nothing holds it back, without closing the tab. Asked again only
// when it's drawn again, never on its own.
import { describe, expect, it } from "vitest";
import { tellBeforeDrawing } from "../../src/renderer/images";

const MINE = "https://a.test/mine.png";
const OTHER = "https://a.test/other.png";

describe("telling the app before drawing a web picture", () => {
  it("an address the app turned down is asked again at the next draw; one it took isn't", async () => {
    const calls: string[][] = [];
    let accept = (srcs: string[]) => srcs.filter((s) => s !== MINE);
    const ready = tellBeforeDrawing(async (srcs) => {
      calls.push(srcs);
      return accept(srcs);
    });
    await ready([MINE, OTHER]);
    expect(calls).toEqual([[MINE, OTHER]]);
    await ready([MINE, OTHER]);
    expect(calls).toEqual([[MINE, OTHER], [MINE]]);
    accept = (srcs) => srcs; // the document it waited in was closed
    await ready([MINE]);
    expect(calls).toEqual([[MINE, OTHER], [MINE], [MINE]]);
    expect(ready([MINE, OTHER])).toBeNull(); // both told: nothing to wait for
    expect(calls).toHaveLength(3);
  });

  it("an app that answers with nothing took nothing", async () => {
    let asked = 0;
    const ready = tellBeforeDrawing(async () => {
      asked++;
      return undefined;
    });
    await ready([MINE]);
    await ready([MINE]);
    expect(asked).toBe(2);
  });

  it("a turned-down address isn't asked again on its own: only when it's drawn again", async () => {
    let asked = 0;
    const ready = tellBeforeDrawing(async () => {
      asked++;
      return [];
    });
    await ready([MINE]);
    await new Promise((r) => setTimeout(r, 50));
    expect(asked).toBe(1);
  });

  it("two draws of the same address before the app answers share one call", async () => {
    let asked = 0;
    const ready = tellBeforeDrawing(async (srcs) => {
      asked++;
      return srcs;
    });
    await Promise.all([ready([MINE]), ready([MINE])]);
    expect(asked).toBe(1);
  });
});
