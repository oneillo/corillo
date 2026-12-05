// Takes the comments out of the app's built scripts and style sheets, so the
// notes written for whoever works on the code (why a thing is as it is, and
// whose words asked for it) stay in the source and don't ship inside the app.
// Nothing else changes: no minifying, no renaming. A script keeps every line
// and column where they were, so its source map still points at the right
// place. The build checks each file against the original before using it (the
// same code once both are minified) and keeps the original if they differ.
//
// Kept: licence comments ("/*!", @license, @preserve), the bundler's notes on
// code with no side effects (/* @__PURE__ */), and the line naming a script's
// source map.
import { transform } from "esbuild";

/** Whether a comment stays: a licence, a bundler's note, or the source map's line. */
function keeps(comment) {
  if (/^\/[*/]!/.test(comment) || /@license|@preserve/i.test(comment)) return true;
  if (/^\/\*\s*[#@]__[A-Z_]+__\s*\*\/$/.test(comment)) return true;
  return /^\/\/[#@] source(Mapping)?URL=/.test(comment);
}

/** Keywords after which a "/" starts a regular expression, not a division. */
const BEFORE_REGEX = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
const WORD = /[\w$\\\u0080-￿]/;
const NUMBER = /0[xXoObB][\da-fA-F_]+n?|(?:\d[\d_]*)?\.?[\d_]*(?:[eE][+-]?\d+)?n?/y;

/**
 * A script without its comments. Each comment that goes leaves its line
 * breaks, and spaces where code follows it on its last line, so nothing after
 * it moves. Throws on a script it can't read to the end (an unclosed string,
 * template or comment).
 */
export function stripScriptComments(code) {
  let out = "";
  let last = 0;
  let i = 0;
  const n = code.length;
  // The last thing read that decides what a "/" means: a regex after an
  // operator or a keyword, a division after a value.
  let prev = { kind: "start" };
  // For each "{" still open: whether it opened a template's ${...}.
  const braces = [];
  if (code.startsWith("#!")) i = code.indexOf("\n") < 0 ? n : code.indexOf("\n");

  const template = (from) => {
    for (let j = from; j < n; j++) {
      if (code[j] === "\\") j++;
      else if (code[j] === "`") return j + 1;
      else if (code[j] === "$" && code[j + 1] === "{") {
        braces.push(true);
        return j + 2;
      }
    }
    throw new Error("A template literal isn't closed.");
  };

  while (i < n) {
    const c = code[i];
    if (c === "/" && (code[i + 1] === "/" || code[i + 1] === "*")) {
      const block = code[i + 1] === "*";
      let end = block ? code.indexOf("*/", i + 2) : code.indexOf("\n", i);
      if (block && end < 0) throw new Error("A comment isn't closed.");
      end = block ? end + 2 : end < 0 ? n : end;
      const comment = code.slice(i, end);
      if (!keeps(comment)) {
        const before = code.slice(last, i);
        const breaks = comment.replace(/[^\n]/g, "");
        if (!/^[ \t]*(\r?\n|$)/.test(code.slice(end, end + 200))) {
          // Code follows on the comment's last line: spaces keep it in place.
          const lastLine = comment.slice(comment.lastIndexOf("\n") + 1);
          out += before + breaks + " ".repeat(lastLine.length);
        } else {
          // Nothing follows: the spaces before the comment go with it.
          out += before.replace(/[ \t]+$/, "") + breaks;
        }
        last = end;
      }
      i = end;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && code[j] !== c) {
        if (code[j] === "\n") throw new Error("A string isn't closed.");
        j += code[j] === "\\" ? 2 : 1;
      }
      if (j >= n) throw new Error("A string isn't closed.");
      i = j + 1;
      prev = { kind: "value" };
      continue;
    }
    if (c === "`") {
      i = template(i + 1);
      prev = { kind: "value" };
      continue;
    }
    if (c === "{") {
      braces.push(false);
      prev = { kind: "punct", value: c };
      i++;
      continue;
    }
    if (c === "}") {
      if (braces.pop()) {
        i = template(i + 1);
        prev = { kind: "value" };
      } else {
        prev = { kind: "punct", value: c };
        i++;
      }
      continue;
    }
    if (c === "/") {
      const regex =
        prev.kind === "start" ||
        (prev.kind === "punct" && ![")", "]", "}", "++", "--"].includes(prev.value)) ||
        (prev.kind === "word" && !prev.afterDot && BEFORE_REGEX.has(prev.value));
      if (!regex) {
        prev = { kind: "punct", value: c };
        i++;
        continue;
      }
      let j = i + 1;
      let inClass = false;
      for (; j < n && (inClass || code[j] !== "/"); j++) {
        if (code[j] === "\n") throw new Error("A regular expression isn't closed.");
        if (code[j] === "\\") j++;
        else if (code[j] === "[") inClass = true;
        else if (code[j] === "]") inClass = false;
      }
      if (j >= n) throw new Error("A regular expression isn't closed.");
      i = j + 1;
      while (i < n && WORD.test(code[i])) i++;
      prev = { kind: "value" };
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/\d/.test(c) || (c === "." && /\d/.test(code[i + 1] ?? ""))) {
      NUMBER.lastIndex = i;
      NUMBER.test(code);
      i = Math.max(NUMBER.lastIndex, i + 1);
      prev = { kind: "value" };
      continue;
    }
    if (WORD.test(c)) {
      let j = i;
      while (j < n && WORD.test(code[j])) j += code[j] === "\\" ? 2 : 1;
      const afterDot = prev.kind === "punct" && (prev.value === "." || prev.value === "?.");
      prev = { kind: "word", value: code.slice(i, j), afterDot };
      i = j;
      continue;
    }
    // Punctuation: the pairs that decide what a following "/" means read as one.
    const two = code.slice(i, i + 2);
    const value = two === "++" || two === "--" || (two === "?." && !/\d/.test(code[i + 2] ?? "")) ? two : c;
    prev = { kind: "punct", value };
    i += value.length;
  }
  if (braces.some(Boolean)) throw new Error("A template literal isn't closed.");
  return out + code.slice(last);
}

/**
 * A style sheet without its comments. A comment alone on its line goes with
 * its line; one between two things with no space beside it becomes an empty
 * comment, which keeps them apart as the comment did.
 */
export function stripStyleComments(css) {
  let out = "";
  let last = 0;
  let i = 0;
  const n = css.length;
  while (i < n) {
    const c = css[i];
    if (c === "/" && css[i + 1] === "*") {
      const close = css.indexOf("*/", i + 2);
      if (close < 0) throw new Error("A comment isn't closed.");
      const end = close + 2;
      if (!keeps(css.slice(i, end))) {
        const lineStart = css.lastIndexOf("\n", i - 1) + 1;
        const after = /^[ \t]*(\r?\n|$)/.exec(css.slice(end, end + 200));
        let before = css.slice(last, i);
        if (after && /^[ \t]*$/.test(css.slice(lineStart, i)) && lineStart >= last) {
          // Alone on its line (or lines): the line goes.
          out += before.replace(/[ \t]+$/, "");
          last = end + after[0].length;
        } else if (after) {
          out += before.replace(/[ \t]+$/, "");
          last = end;
        } else {
          const glued = i > 0 && !/\s/.test(css[i - 1]) && !/\s/.test(css[end] ?? " ");
          out += before + (glued ? "/**/" : "");
          last = end;
        }
      }
      i = end;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && css[j] !== c && css[j] !== "\n") j += css[j] === "\\" ? 2 : 1;
      i = j + 1;
      continue;
    }
    // An unquoted url(...): what's inside is the address, comment marks and all.
    if ((c === "u" || c === "U") && /^url\(\s*[^'"\s)]/i.test(css.slice(i, i + 40)) && !/[\w-]/.test(css[i - 1] ?? "")) {
      const close = css.indexOf(")", i);
      i = close < 0 ? n : close + 1;
      continue;
    }
    i++;
  }
  return out + css.slice(last);
}

/** The same code, as esbuild reads it: both minified, with no comments, match. */
async function sameCode(a, b, loader) {
  const min = async (code) => (await transform(code, { loader, minify: true, legalComments: "none", logLevel: "silent" })).code;
  return (await min(a)) === (await min(b));
}

/**
 * A built file's text without its comments, checked to be the same code; or
 * the file as it was, with the reason, when it can't be done safely.
 */
export async function withoutComments(text, kind) {
  try {
    const stripped = kind === "css" ? stripStyleComments(text) : stripScriptComments(text);
    if (!(await sameCode(text, stripped, kind === "css" ? "css" : "js"))) return { text, problem: "the code changed" };
    return { text: stripped };
  } catch (error) {
    return { text, problem: error instanceof Error ? error.message : String(error) };
  }
}
