import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { RecoveryError } from "../core/errors.mjs";

const crcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const safeDate = date < new Date(1980, 0, 1) ? new Date(1980, 0, 1) : date;
  return {
    date:
      ((safeDate.getFullYear() - 1980) << 9) |
      ((safeDate.getMonth() + 1) << 5) |
      safeDate.getDate(),
    time:
      (safeDate.getHours() << 11) |
      (safeDate.getMinutes() << 5) |
      Math.floor(safeDate.getSeconds() / 2),
  };
}

function posixPath(value) {
  return value.split("\\").join("/");
}

async function filesUnder(root) {
  const files = [];
  async function visit(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const path = join(directory, entry.name);
      const details = await lstat(path);
      if (details.isSymbolicLink()) {
        throw new RecoveryError(`ZIP input contains a symlink: ${path}`, {
          status: "unsupported",
          code: "ZIP_SYMLINK_REJECTED",
        });
      }
      if (details.isDirectory()) await visit(path);
      else if (details.isFile()) files.push({ path, details });
    }
  }
  await visit(root);
  return files;
}

function uint32(value) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RecoveryError("ZIP64 archives are not supported", {
      status: "unsupported",
      code: "ZIP64_UNSUPPORTED",
    });
  }
  return value;
}

export async function packDirectory(sourceDirectory, zipPath, options = {}) {
  const source = resolve(sourceDirectory);
  const prefix = options.keepParent === false ? "" : `${basename(source)}/`;
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const file of await filesUnder(source)) {
    const bytes = await readFile(file.path);
    const compressed = deflateRawSync(bytes, { level: 9 });
    const name = Buffer.from(
      `${prefix}${posixPath(relative(source, file.path))}`,
      "utf8",
    );
    const checksum = crc32(bytes);
    const timestamp = dosDateTime(file.details.mtime);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(timestamp.time, 10);
    local.writeUInt16LE(timestamp.date, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(uint32(compressed.length), 18);
    local.writeUInt32LE(uint32(bytes.length), 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(timestamp.time, 12);
    central.writeUInt16LE(timestamp.date, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(uint32(compressed.length), 20);
    central.writeUInt32LE(uint32(bytes.length), 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(((file.details.mode & 0xffff) << 16) >>> 0, 38);
    central.writeUInt32LE(uint32(offset), 42);
    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const centralOffset = offset;
  const centralBytes = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  const entryCount = centralParts.length / 2;
  if (entryCount > 0xffff) {
    throw new RecoveryError("ZIP has too many entries", {
      status: "unsupported",
      code: "ZIP64_UNSUPPORTED",
    });
  }
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entryCount, 8);
  end.writeUInt16LE(entryCount, 10);
  end.writeUInt32LE(uint32(centralBytes.length), 12);
  end.writeUInt32LE(uint32(centralOffset), 16);
  end.writeUInt16LE(0, 20);
  const archive = Buffer.concat([...localParts, centralBytes, end]);
  await mkdir(dirname(resolve(zipPath)), { recursive: true });
  const temporary = `${resolve(zipPath)}.part-${process.pid}-${Date.now()}`;
  try {
    await writeFile(temporary, archive, { flag: "wx", mode: 0o600 });
    await rename(temporary, resolve(zipPath));
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
  return {
    path: resolve(zipPath),
    bytes: archive.length,
    sha256: createHash("sha256").update(archive).digest("hex"),
    entries: entryCount,
  };
}

function findEndRecord(bytes) {
  const minimum = Math.max(0, bytes.length - 65557);
  for (let index = bytes.length - 22; index >= minimum; index -= 1) {
    if (bytes.readUInt32LE(index) === 0x06054b50) return index;
  }
  throw new RecoveryError("ZIP end record was not found", {
    status: "unsupported",
    code: "ZIP_FORMAT_INVALID",
  });
}

function safeArchivePath(name) {
  const normalized = name.replaceAll("\\", "/");
  if (
    !normalized ||
    normalized.includes("\0") ||
    isAbsolute(normalized) ||
    /^[A-Za-z]:/.test(normalized) ||
    normalized.split("/").includes("..")
  ) {
    throw new RecoveryError("ZIP contains an unsafe path", {
      status: "unsupported",
      code: "ZIP_PATH_REJECTED",
    });
  }
  return normalized;
}

export async function extractZip(zipPath, destinationDirectory) {
  const bytes = await readFile(resolve(zipPath));
  const endOffset = findEndRecord(bytes);
  const entryCount = bytes.readUInt16LE(endOffset + 10);
  const centralSize = bytes.readUInt32LE(endOffset + 12);
  const centralOffset = bytes.readUInt32LE(endOffset + 16);
  if (
    entryCount === 0xffff ||
    centralSize === 0xffffffff ||
    centralOffset === 0xffffffff
  ) {
    throw new RecoveryError("ZIP64 archives are not supported", {
      status: "unsupported",
      code: "ZIP64_UNSUPPORTED",
    });
  }
  const destination = resolve(destinationDirectory);
  await mkdir(destination, { recursive: true });
  let cursor = centralOffset;
  let extracted = 0;
  for (let index = 0; index < entryCount; index += 1) {
    if (bytes.readUInt32LE(cursor) !== 0x02014b50) {
      throw new RecoveryError("ZIP central directory is invalid", {
        status: "unsupported",
        code: "ZIP_FORMAT_INVALID",
      });
    }
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const checksum = bytes.readUInt32LE(cursor + 16);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const uncompressedSize = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const externalAttributes = bytes.readUInt32LE(cursor + 38);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const name = safeArchivePath(
      bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8"),
    );
    cursor += 46 + nameLength + extraLength + commentLength;
    if (flags & 0x0001) {
      throw new RecoveryError("Encrypted ZIP entries are unsupported", {
        status: "unsupported",
        code: "ZIP_ENCRYPTION_UNSUPPORTED",
      });
    }
    const unixMode = externalAttributes >>> 16;
    if ((unixMode & 0o170000) === 0o120000) {
      throw new RecoveryError("ZIP symlink entries are rejected", {
        status: "unsupported",
        code: "ZIP_SYMLINK_REJECTED",
      });
    }
    const outputPath = join(destination, ...name.split("/"));
    if (name.endsWith("/")) {
      await mkdir(outputPath, { recursive: true });
      continue;
    }
    if (bytes.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new RecoveryError("ZIP local entry is invalid", {
        status: "unsupported",
        code: "ZIP_FORMAT_INVALID",
      });
    }
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = bytes.subarray(dataOffset, dataOffset + compressedSize);
    const content =
      method === 0
        ? Buffer.from(compressed)
        : method === 8
          ? inflateRawSync(compressed)
          : null;
    if (!content) {
      throw new RecoveryError(`Unsupported ZIP compression method: ${method}`, {
        status: "unsupported",
        code: "ZIP_COMPRESSION_UNSUPPORTED",
      });
    }
    if (content.length !== uncompressedSize || crc32(content) !== checksum) {
      throw new RecoveryError(`ZIP integrity failed for ${name}`, {
        status: "failed",
        code: "ZIP_INTEGRITY_FAILED",
      });
    }
    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, content, { flag: "wx", mode: 0o600 });
    extracted += 1;
  }
  return { destination, entries: extracted };
}
