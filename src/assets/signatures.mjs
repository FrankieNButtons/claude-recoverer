import { extname } from "node:path";

export function detectFileSignature(bytes) {
  const hex = bytes.subarray(0, 16).toString("hex");
  if (hex.startsWith("504b0304")) return "zip";
  if (bytes.subarray(0, 5).toString("ascii") === "%PDF-") return "pdf";
  if (hex.startsWith("89504e470d0a1a0a")) return "png";
  if (hex.startsWith("ffd8ff")) return "jpeg";
  if (hex.startsWith("d0cf11e0a1b11ae1")) return "ole";
  if (
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "webp";
  }
  return "unknown";
}

export function validateFileSignature(fileName, signature) {
  const extension = extname(fileName).toLowerCase();
  const expected = new Map([
    [".docx", "zip"],
    [".xlsx", "zip"],
    [".pptx", "zip"],
    [".pdf", "pdf"],
    [".png", "png"],
    [".jpg", "jpeg"],
    [".jpeg", "jpeg"],
    [".doc", "ole"],
    [".xls", "ole"],
    [".ppt", "ole"],
    [".webp", "webp"],
  ]).get(extension);
  if (expected && signature !== expected) {
    throw new Error(
      `Invalid ${extension || "file"} signature: expected ${expected}, received ${signature}`,
    );
  }
}
