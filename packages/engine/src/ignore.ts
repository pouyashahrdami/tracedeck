import { readFileSync } from "node:fs";
import path from "node:path";

export const IGNORE_FILE = ".tracedeckignore";

export interface IgnoreRules {
  /** True when a project-relative path (with `/`) is excluded from indexing. */
  ignores(rel: string): boolean;
  /** Directory rules as VS Code exclude globs, so `findFiles` skips them before its file cap counts them. */
  dirGlobs: string[];
}

const esc = (s: string) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&");

/** `*` stays inside a segment, `**` crosses segments, `?` is one character. */
function globToRegex(glob: string): string {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      out += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (c === "*") out += "[^/]*";
    else if (c === "?") out += "[^/]";
    else out += esc(c);
  }
  return out;
}

/**
 * A small gitignore-style list for what TraceDeck should not index (vendored code, generated clients, huge fixtures).
 * `#` comments and blank lines are skipped. A pattern without `/` matches a file or folder name anywhere; one with `/`
 * is anchored at the project root; a trailing `/` means folders only. No negation (`!`): shortcut, add it if a repo needs it.
 */
export function parseIgnore(text: string): IgnoreRules {
  const regexes: RegExp[] = [];
  const dirGlobs: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    const dirOnly = line.endsWith("/");
    line = line.replace(/\/+$/, "");
    const anchored = line.includes("/"); // a leading "/" counts, as in gitignore
    line = line.replace(/^\.?\//, "");
    if (!line) continue;
    const body = globToRegex(line);
    const head = anchored ? "^" : "^(?:.*/)?";
    regexes.push(new RegExp(`${head}${body}(?:/.*)?$`)); // a match also covers everything below it
    if (dirOnly) dirGlobs.push(anchored ? `${line}/**` : `**/${line}/**`);
  }
  return { ignores: (rel) => regexes.some((r) => r.test(rel)), dirGlobs };
}

export function loadIgnore(root: string): IgnoreRules {
  try {
    return parseIgnore(readFileSync(path.join(root, IGNORE_FILE), "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return parseIgnore("");
    throw err; // an unreadable ignore file must not silently index what the user excluded
  }
}
