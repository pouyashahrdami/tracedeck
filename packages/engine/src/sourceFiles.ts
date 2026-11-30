import { renameSync, writeFileSync } from "node:fs";
import type { Lang } from "./types.js";

/** What counts as indexable source; shared by the editor and the CLI so both see the same files. */
export const EXT_LANG: Record<string, Lang> = {
  ".ts": "typescript", ".mts": "typescript", ".cts": "typescript", ".tsx": "tsx",
  ".js": "javascript", ".jsx": "javascript", ".mjs": "javascript", ".cjs": "javascript",
  ".py": "python", ".sql": "sql",
  ".go": "go", ".rs": "rust", ".java": "java",
};
export const IGNORED_DIRS = ["node_modules", ".git", "dist", "build", "out", ".next", "coverage", "target", "vendor", ".venv", "venv", "__pycache__", ".tracedeck"];
export const GENERATED = /\.(d\.ts|min\.js)$/;
export const SECRET = /(^|\/)(\.env.*|.*\.(pem|key|p12)|.*secret.*|.*credential.*)$/i;
export const TEST_PATH = /(^|\/)(test|tests|__tests__|spec)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.(py|go)$/;
/** A 20k-line source file is ~700 KB and parses in well under a second; this only stops giant dumps. */
export const MAX_FILE_BYTES = 3_000_000;

/** Write `content` to `filePath` via a unique temp file + atomic rename. */
export function writeFileAtomic(filePath: string, content: string): void {
  const tmp = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, filePath);
}
