import { watch } from "node:fs";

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
