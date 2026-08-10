import { createHash } from "node:crypto";
import { writeFileAtomic } from "../core/filesystem.mjs";
import { detectFileSignature, validateFileSignature } from "./signatures.mjs";

function delay(milliseconds) {
  return new Promise((accept) => setTimeout(accept, milliseconds));
}

export async function recoverRemoteAsset(session, options) {
  let lastError = null;
  for (let attempt = 1; attempt <= (options.attempts ?? 3); attempt += 1) {
    try {
      const response = await session.requestBytes(options.url, {
        referer: options.referer,
        timeoutMs: options.timeoutMs,
      });
      if (response.bytes.length === 0) {
        throw new Error("Download returned an empty response body");
      }
      const signature = detectFileSignature(response.bytes);
      validateFileSignature(options.fileName, signature);
      if (options.destination) {
        await writeFileAtomic(options.destination, response.bytes, {
          force: options.force,
        });
      }
      return {
        bytes: response.bytes.length,
        sha256: createHash("sha256").update(response.bytes).digest("hex"),
        signature,
        httpStatus: response.status,
        contentType: response.headers.get("content-type"),
        contentDisposition: response.headers.get("content-disposition"),
      };
    } catch (error) {
      lastError = error;
      const retryable =
        error.name === "TimeoutError" ||
        error.cause?.name === "TimeoutError" ||
        error.httpStatus === 429 ||
        (error.httpStatus >= 500 && error.httpStatus <= 599);
      if (!retryable || attempt === (options.attempts ?? 3)) break;
      await delay(attempt * 500);
    }
  }
  throw lastError ?? new Error("Asset recovery failed");
}
