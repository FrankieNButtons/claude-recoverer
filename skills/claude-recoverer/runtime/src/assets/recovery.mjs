import { createHash } from "node:crypto";
import { writeFileAtomic } from "../core/filesystem.mjs";
import { detectFileSignature, validateFileSignature } from "./signatures.mjs";

export async function recoverRemoteAsset(session, options) {
  const response = await session.requestBytes(options.url, {
    referer: options.referer,
    timeoutMs: options.timeoutMs,
    phase: "asset-download",
    resourceType: options.resourceType ?? "output-file",
  });
  if (response.bytes.length === 0) {
    throw new Error("Download returned an empty response body");
  }
  const signature = detectFileSignature(response.bytes);
  validateFileSignature(options.fileName, signature);
  const sha256 = createHash("sha256").update(response.bytes).digest("hex");
  if (options.destination) {
    await writeFileAtomic(options.destination, response.bytes, {
      force: options.force,
    });
  }
  return {
    bytes: response.bytes.length,
    sha256,
    signature,
    httpStatus: response.status,
    attempts: response.attempts,
    contentType: response.headers.get("content-type"),
    contentDisposition: response.headers.get("content-disposition"),
  };
}
