// Runs in a worker thread: parses files for ParsePool. Bundled as its own file (dist/parseWorker.js).
import { parentPort } from "node:worker_threads";
import { indexFile, type IndexInput } from "./indexFile.js";

parentPort!.on("message", async (job: IndexInput & { id: number }) => {
  try {
    parentPort!.postMessage({ id: job.id, units: await indexFile(job) });
  } catch (err) {
    parentPort!.postMessage({ id: job.id, error: err instanceof Error ? err.message : String(err) });
  }
});
