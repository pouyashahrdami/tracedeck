// Agent-facing entry point (run: bun packages/engine/src/cli.ts, or the bundled dist/cli.js).
import { run } from "./cliRun.js";

run(process.argv.slice(2), process.cwd(), process.env).then(
  (r) => {
    if (r.out) process.stdout.write(r.out);
    if (r.err) process.stderr.write(r.err);
    process.exitCode = r.code;
  },
  (err) => {
    console.error(`tracedeck: ${err instanceof Error ? err.message : err}`);
    process.exitCode = 1;
  },
);
