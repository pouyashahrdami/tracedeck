import { existsSync, readFileSync, statSync, watch } from "node:fs";
import path from "node:path";

/** Resolve `.git` for both normal repos (`.git` directory) and git worktrees (`.git` file with `gitdir: ...`). */
export function resolveGitDir(workspaceRoot: string): string | undefined {
  const dotGit = path.join(workspaceRoot, ".git");
  if (!existsSync(dotGit)) return undefined;
  try {
    const st = statSync(dotGit);
    if (st.isDirectory()) return dotGit;
    if (st.isFile()) {
      const m = readFileSync(dotGit, "utf8").match(/^gitdir:\s*(.+)$/m);
      if (m) {
        const resolved = path.resolve(workspaceRoot, m[1]!.trim());
        if (existsSync(resolved) && statSync(resolved).isDirectory()) return resolved;
      }
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** Calls `onChange` once, debounced, when HEAD or index change in `gitDir` (checkout, pull, rebase). Returns a disposer. */
export function watchGit(gitDir: string, onChange: () => void, debounceMs = 1000): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const w = watch(gitDir, (_event, name) => {
    if (name !== "HEAD" && name !== "index") return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(onChange, debounceMs);
  });
  return () => {
    if (timer) clearTimeout(timer);
    w.close();
  };
}
