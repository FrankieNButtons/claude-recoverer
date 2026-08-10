import { exitCodeFor } from "./exit-codes.mjs";

export function emitResult(result, options = {}) {
  const stream = options.stream ?? process.stdout;
  stream.write(`${JSON.stringify(result, null, 2)}\n`);
  return exitCodeFor(result.status ?? (result.ok === false ? "failed" : "ok"));
}
