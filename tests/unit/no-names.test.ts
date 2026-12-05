// Nothing Corillo ships names the person running the tests. Whoever publishes
// it keeps their name out of the code, the tests and the docs, so a new owner
// changes nothing to make it theirs (the owner, 2026-11-25: tools he builds
// are open-sourced, and his own details live in one place a new person swaps
// out). The name is never written here: it is read at run time from git's
// settings and the Mac's account, so this test names nobody.
//
// What ships: every file in the repository except the private notes that
// stays-private.md lists (the public copy is made the same way), and the
// built app in dist/ (without the source maps, which the app leaves out).
//
// Where the publisher's name is allowed, and nowhere else: LICENSE, the
// copyright line the packaging script puts in the app's About box, the app ID
// and the GitHub address (the app ID is made from it).
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
// @ts-expect-error: a plain JavaScript script, with no types of its own
import { APP_ID } from "../../scripts/package-names.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");

/** A command's output, or "" when it can't run (no git, not a Mac). */
function run(command: string, args: string[]): string {
  try {
    return execFileSync(command, args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

/** The person running the tests: their full name, as git and the Mac know it. */
function namesOfTester(): string[] {
  const full = [run("git", ["config", "user.name"]), process.platform === "darwin" ? run("id", ["-F"]) : ""];
  return [...new Set(full.map((n) => n.replace(/\s+/g, " ").trim()).filter(Boolean))];
}

/**
 * What to look for: each full name, and each of its parts with at least three
 * letters ("Ana María Ruiz": "Ana", "María", "Ruiz"). Any case, a whole word
 * only, and an apostrophe in the name also written another way or left out.
 */
function namePatterns(fullNames: string[]): RegExp[] {
  const parts = fullNames.flatMap((n) => [n, ...n.split(" ")]).filter((p) => (p.match(/\p{L}/gu) ?? []).length >= 3);
  const unique = [...new Set(parts.map((p) => p.toLowerCase()))];
  return unique.map((p) => {
    const body = p
      .split("")
      .map((c) => (/['’ʼ`´]/.test(c) ? "['’ʼ`´._-]?" : /\s/.test(c) ? "\\s+" : c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")))
      .join("");
    return new RegExp(`(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`, "giu");
  });
}

/** The repository's files: the ones git tracks, or in a copy without git, every file but what's built or installed. */
function repositoryFiles(): string[] {
  const tracked = run("git", ["ls-files", "-z"])
    .split("\0")
    .filter((f) => f && existsSync(join(ROOT, f)));
  if (tracked.includes("package.json")) return tracked;
  const skip = new Set(["node_modules", "vendor", "dist", "release", ".git", ".claude", "test-results"]);
  const walk = (dir: string): string[] =>
    readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) return skip.has(e.name) ? [] : walk(path);
      return e.isFile() ? [path] : [];
    });
  return walk("");
}

/** The private notes stays-private.md lists ("roadmap/" is a whole folder). None in a public copy, which has no such list. */
function privatePaths(): string[] {
  const list = join(ROOT, "stays-private.md");
  if (!existsSync(list)) return [];
  return [...readFileSync(list, "utf8").matchAll(/^- `([^`]+)`:/gm)].map((m) => m[1]);
}

/** Every file the public copy takes. */
function shippedFiles(): string[] {
  const hidden = privatePaths();
  return repositoryFiles().filter((f) => !hidden.some((p) => (p.endsWith("/") ? f.startsWith(p) : f === p)));
}

/** The built app's files, as packaging copies them: no source maps, no build list. */
function builtFiles(): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
      const path = `${dir}/${e.name}`;
      if (e.isDirectory()) return walk(path);
      return e.isFile() && !path.endsWith(".map") && !path.endsWith("bundled-files.json") ? [path] : [];
    });
  return walk("dist");
}

/** The GitHub address, made from the app ID ("io.github.<user>.corillo"). */
const githubAddress = new RegExp(`github\\.com/${(APP_ID as string).split(".")[2]}/corillo`, "gi");

/** A file's text with the allowed places taken out, and the words to search. */
function searchable(file: string): string {
  const bytes = readFileSync(join(ROOT, file));
  const binary = bytes.subarray(0, 8000).includes(0);
  let text = binary ? bytes.toString("latin1") : bytes.toString("utf8");
  text = text.replaceAll(APP_ID as string, "").replace(githubAddress, "");
  if (file === "scripts/package-mac.mjs") text = text.replace(/^.*NSHumanReadableCopyright: "Copyright ©.*$/m, "");
  return text;
}

/** Each place a file names the person: "file:line (the name as written)". */
function namesIn(files: string[], patterns: RegExp[]): string[] {
  const found: string[] = [];
  for (const file of files) {
    if (file === "LICENSE") continue;
    const lines = searchable(file).split("\n");
    lines.forEach((line, i) => {
      for (const re of patterns) for (const m of line.matchAll(re)) found.push(`${file}:${i + 1} (${m[0]})`);
    });
  }
  return found;
}

const names = namesOfTester();
const patterns = namePatterns(names);

describe("nothing Corillo ships names the person running the tests", () => {
  it.skipIf(!names.length)("not in any file of the public copy", () => {
    const files = shippedFiles();
    expect(files.length).toBeGreaterThan(100);
    expect(files).toContain("src/renderer/app.ts");
    expect(namesIn(files, patterns)).toEqual([]);
  });

  it.skipIf(!names.length || !existsSync(join(ROOT, "dist", "app.js")))("not in the built app", () => {
    const files = builtFiles();
    expect(files).toContain("dist/app.js");
    expect(namesIn(files, patterns)).toEqual([]);
  });
});

describe("how names are looked for", () => {
  const find = (fullName: string, text: string) => namePatterns([fullName]).flatMap((re) => [...text.matchAll(re)].map((m) => m[0]));

  it("finds the whole name and each part, in any case", () => {
    expect(find("Ana María Ruiz", "Ana María Ruiz wrote this")).toEqual(["Ana María Ruiz", "Ana", "María", "Ruiz"]);
    expect(find("Ana Ruiz", "// RUIZ, 2026-11-09: keep it")).toEqual(["RUIZ"]);
    expect(find("Ana Ruiz", "ana's call")).toEqual(["ana"]);
  });

  it("finds an apostrophe in a name however it's written, or left out", () => {
    for (const written of ["O'Hara", "O’Hara", "OHara", "o_hara", "o.hara"]) expect(find("Jo O'Hara", `by ${written}`)).toEqual([written]);
  });

  it("only as a whole word, and never a part shorter than three letters", () => {
    expect(find("Ana Ruiz", "banana, Anabel, ruizes, ana2")).toEqual([]);
    expect(find("Li Wu", "Li and Wu")).toEqual([]);
    expect(find("Li Wu", "by Li Wu")).toEqual(["Li Wu"]);
  });

  it("leaves out the private notes, and keeps everything else", () => {
    const files = shippedFiles();
    for (const f of files) expect(f.startsWith("review/")).toBe(false);
    if (existsSync(join(ROOT, "stays-private.md"))) {
      expect(files).not.toContain("stays-private.md");
      expect(files).not.toContain("context.md");
    }
    expect(files).toContain("LICENSE");
    expect(files).toContain("README.md");
  });
});
