// The build takes the comments out of the app's scripts and style sheets
// (roadmap Batch 27: nothing of the owner's inside the app), and changes
// nothing else: what runs is the same, and a script's lines and columns stay
// where they were for its source map.
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
// @ts-expect-error: a plain JavaScript script, with no types of its own
import { stripScriptComments, stripStyleComments, withoutComments } from "../../scripts/strip-comments.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const js = (code: string): string => stripScriptComments(code);
const css = (code: string): string => stripStyleComments(code);

describe("a script's comments", () => {
  it("go, line and block alike, and everything else stays where it was", () => {
    const code = ["// Why this is so (someone, 2026-11-09).", "const a = 1; // a note", "/**", " * More notes.", " */", "const b = /* inline */ 2;", ""].join("\n");
    const out = js(code);
    expect(out).toBe(["", "const a = 1;", "", "", "", `const b = ${" ".repeat(13)}2;`, ""].join("\n"));
    expect(out.split("\n").length).toBe(code.split("\n").length);
    expect(out.split("\n")[5].indexOf("2;")).toBe(code.split("\n")[5].indexOf("2;"));
  });

  it("keep their line breaks, so a break that ends a statement still does", () => {
    expect(js("return /* one\n two */ x")).toBe(`return \n${" ".repeat(8)}x`);
    expect(js("let a = b /* x */\n(c)")).toBe("let a = b\n(c)");
  });

  it("stay where they are only words in a string, a template or a regular expression", () => {
    const code = [
      `const a = "// not a comment", b = '/* nor this */';`,
      "const c = `a ${`// inner ${1 + 2} /*`} b /* still text */`;",
      "const d = /[/*]/g.test(x) || /\\/\\//.test(y);",
      "const e = f / g / h; // a note",
      "const i = j.of / 2, k = typeof /x*/.source;",
      "if (l) return /a\\/b*/.exec(m);",
      "",
    ].join("\n");
    expect(js(code)).toBe(code.replace(" // a note", ""));
  });

  it("stay when they are a licence, the bundler's notes or the source map's line", () => {
    const code = ["#!/usr/bin/env node", "/*! Some Library | MIT */", "/** @license BSD */", "const a = /* @__PURE__ */ f();", "// gone", "//# sourceMappingURL=app.js.map", ""].join("\n");
    expect(js(code)).toBe(code.replace("// gone", ""));
  });

  it("are left alone when the script can't be read to the end", () => {
    expect(() => js('const a = "open')).toThrow(/string/);
    expect(() => js("/* open")).toThrow(/comment/);
    expect(() => js("const a = `open ${b")).toThrow(/template/);
  });
});

describe("a style sheet's comments", () => {
  it("go, and a comment alone on its lines goes with them", () => {
    const code = ["/* Why the page looks so (someone). */", ".a {", "  color: red; /* note */", "  /* a", "     longer note */", "  margin: 0;", "}", ""].join("\n");
    expect(css(code)).toBe([".a {", "  color: red;", "  margin: 0;", "}", ""].join("\n"));
  });

  it("stay where they are only words in a string or an address, and licences stay", () => {
    const code = ['.a::before { content: "/* not a comment */"; }', ".b { background: url(http://example.com/a/*b.png); }", "/*! Some Font | OFL */", ""].join("\n");
    expect(css(code)).toBe(code);
  });

  it("keep two things apart that they kept apart", () => {
    expect(css(".a/* note */.b { color: red }")).toBe(".a/**/.b { color: red }");
    expect(css(".a /* note */.b { color: red }")).toBe(".a .b { color: red }");
  });
});

describe("the build's check that the code is the same", () => {
  it("keeps the file as it was when taking the comments out would change it", async () => {
    // A regular expression straight after a block reads, to this simple reader, as a division: "/=/*2" then starts a comment.
    const tricky = 'if (a) {\n  b();\n}\n/=/*2;\nlet t = "*/";\n';
    const result = await withoutComments(tricky, "js");
    expect(result.text).toBe(tricky);
    expect(result.problem).toBeTruthy();
    const unreadable = await withoutComments('let a = "open', "js");
    expect(unreadable).toEqual({ text: 'let a = "open', problem: expect.stringMatching(/string/) });
  });

  it("passes the app's own style sheets with every comment gone but the licence's", async () => {
    for (const file of ["style.css", "export.css", "about.css"]) {
      const result = await withoutComments(readFileSync(join(ROOT, "src/renderer", file), "utf8"), "css");
      expect(result.problem, file).toBeUndefined();
      for (const m of result.text.matchAll(/\/\*[\s\S]*?\*\//g)) expect(m[0], file).toMatch(/^\/\*!/);
    }
  });
});

describe("the built app", () => {
  const built = (file: string) => join(ROOT, "dist", file);
  it.skipIf(!existsSync(built("app.js")))("holds no comments but licences, the bundler's notes and the source map's line", () => {
    for (const file of ["app.js", "main.cjs", "preload.cjs", "export-page.js", "mcp.cjs"]) {
      const text = readFileSync(built(file), "utf8");
      expect(js(text) === text, file).toBe(true);
    }
    for (const file of ["style.css", "export.css", "about.css"]) {
      const text = readFileSync(built(file), "utf8");
      expect(css(text) === text, file).toBe(true);
    }
  });
});
