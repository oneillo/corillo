// Opening a document's links, as the window asks (the review of Batch 21,
// S21-56, moved this out of main.ts): a web or email address in the browser,
// a document in a tab, another kind of file shown in Finder, and an Obsidian
// note or picture found where Obsidian would. Which links a document has is
// read in doc-links.ts, and where Obsidian keeps notes in vault.ts. It runs
// without Electron: main.ts hands it the window's parts.
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { MARKDOWN_NAMED, OPENS_AS_MARKDOWN } from "../core/doc-names";
import { isPicture } from "../core/obsidian";
import type { OpenDoc } from "./doc-on-disk";
import { linkKey, linksIn, notesIn } from "./doc-links";
import { findLinked } from "./vault";

export interface LinksHost {
  docs: Map<string, OpenDoc>;
  /** A short notice on the document's tab. */
  notice(text: string, detail: string, docId?: string): void;
  openDocument(filePath: string): unknown;
  /** A box that tells the person something (dialog.showMessageBox, of type info). */
  say(message: string, detail: string): Promise<unknown>;
  /** The browser or mail app opens the address (shell.openExternal). */
  openExternal(url: string): Promise<void>;
  /** Finder shows the file, never runs it (shell.showItemInFolder). */
  showInFinder(file: string): void;
  /** Answer one of the window's questions (ipcMain.handle). */
  handle(channel: string, answer: (...args: unknown[]) => unknown): void;
}

// The window opens a link only if it's in the document: the document's text
// as last saved is read the same way the window reads it (see doc-links.ts).
// A link typed a moment ago and clicked at once is waited for until that
// typing is saved (within two seconds, see the tab's saving).
const LINK_SAVE_WAIT_MS = 3000;

/** Given its parts once, as main.ts starts (and by each unit test). */
export function setUpLinks(host: LinksHost): void {
  const { docs, notice, openDocument } = host;

  /** A link the window asked to open isn't in its document as saved: refused, and the person is told. */
  function linkRefused(doc: OpenDoc, what: "link" | "note link"): void {
    notice(
      `Corillo can't open this ${what}.`,
      "It opens only links saved in the document, and this one isn't saved there. If the document can't be saved right now, the status bar says why.",
      doc.id,
    );
  }

  /** Whether the document's text, as last saved, passes this test, waiting a moment for typing not saved yet. */
  async function inDocument(doc: OpenDoc, has: (text: string) => boolean): Promise<boolean> {
    const until = Date.now() + LINK_SAVE_WAIT_MS;
    let looked: string | null = null;
    for (;;) {
      if (doc.diskText !== looked) {
        looked = doc.diskText;
        if (has(looked)) return true;
      }
      if (Date.now() >= until || !docs.has(doc.id)) return false;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  // A link in a document (Cmd-click, or Open Link): a web or email address
  // opens in the browser. A link to a file follows the Obsidian links' rules
  // below: a document opens in a tab, another kind of file is shown in Finder,
  // never run, and one that can't be found says so. A heading the window
  // couldn't find in the document (#risks) says so too.
  host.handle("app:open-link", async (_e, href: unknown, id: unknown) => {
    if (typeof href !== "string" || typeof id !== "string") return;
    const doc = docs.get(id);
    if (!doc) return;
    // Only a link that's in the document, which the person clicked: one the window made up is refused.
    if (!href.startsWith("#") && !(await inDocument(doc, (text) => linksIn(text).has(linkKey(href))))) {
      linkRefused(doc, "link");
      return;
    }
    if (/^(https?|mailto):/i.test(href)) return host.openExternal(linkKey(href)); // written as browsers expect: Café as Caf%C3%A9
    const say = (message: string, detail: string) => host.say(message, detail);
    const decoded = (part: string) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    };
    if (href.startsWith("#")) {
      const heading = decoded(href.slice(1)).trim();
      if (heading) await say(`Corillo can't find the heading "${heading}".`, "It isn't in this document. It may have been renamed or taken out.");
      return;
    }
    // Any other kind of address isn't Corillo's to open. (A file: address isn't a link in a document: Markdown readers leave it as text.)
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return;
    const written = decoded(href.replace(/[?#].*$/, ""));
    if (!written) return;
    let file: string | null = path.resolve(path.dirname(doc.filePath), written);
    if (!fs.existsSync(file)) file = path.isAbsolute(written) ? null : await findLinked(doc.filePath, written);
    if (file && OPENS_AS_MARKDOWN.test(file) && fs.statSync(file).isFile()) openDocument(file);
    else if (file) host.showInFinder(file); // another kind of file is shown in Finder, never run
    else await say(`Corillo can't find "${written}".`, "It isn't where the link points. It may not have been written yet, or it may have been moved or renamed.");
  });

  // Obsidian links (see vault.ts for where Corillo looks).
  host.handle("obsidian:find-picture", async (_e, id: unknown, name: unknown) => {
    const doc = docs.get(id as string);
    if (!doc || typeof name !== "string" || !isPicture(name)) return null; // a picture, never another kind of file
    const file = await findLinked(doc.filePath, name);
    return file ? pathToFileURL(file).href : null;
  });
  host.handle("obsidian:open-note", async (_e, id: unknown, target: unknown) => {
    const doc = docs.get(id as string);
    if (!doc || typeof target !== "string") return;
    if (!(await inDocument(doc, (text) => notesIn(text).has(target)))) {
      linkRefused(doc, "note link");
      return;
    }
    const file = await findLinked(doc.filePath, target);
    if (file && MARKDOWN_NAMED.test(file)) openDocument(file);
    else if (file) host.showInFinder(file); // another kind of file is shown in Finder, never run
    else
      await host.say(
        `Corillo can't find the note "${target}".`,
        "It isn't next to this document or anywhere in its Obsidian vault. It may not have been written yet, or it may have been renamed.",
      );
  });
}
