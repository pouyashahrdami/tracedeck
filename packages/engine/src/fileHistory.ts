export interface FileHistory {
  commits: number;
  authors: number;
}

/** Parses `git log --no-merges --name-only --format=@%an` into commits and distinct authors per file. */
export function parseFileHistory(log: string): Map<string, FileHistory> {
  const files = new Map<string, { commits: number; authors: Set<string> }>();
  let author = "";
  for (const line of log.split("\n")) {
    if (line.startsWith("@")) author = line.slice(1);
    else if (line.trim()) {
      const f = files.get(line) ?? { commits: 0, authors: new Set<string>() };
      f.commits++;
      f.authors.add(author);
      files.set(line, f);
    }
  }
  return new Map([...files].map(([p, f]) => [p, { commits: f.commits, authors: f.authors.size }]));
}
