import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
} from "node:fs";
import {
  lstat,
  link,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
  stat,
} from "node:fs/promises";
import { deflateRawSync, createInflateRaw } from "node:zlib";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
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

export const DEFAULT_ZIP_LIMITS = Object.freeze({
  maxEntries: 10000,
  maxEntryBytes: 512 * 1024 * 1024,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
  maxCompressionRatio: 200,
  maxPathDepth: 32,
  maxPathLength: 1024,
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
    await link(temporary, resolve(zipPath));
    await rm(temporary, { force: true });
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
  if (bytes.length < 22) {
    throw new RecoveryError("ZIP file is truncated", {
      status: "unsupported",
      code: "ZIP_FORMAT_INVALID",
    });
  }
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
    normalized.split("/").includes("..") ||
    normalized.startsWith("/") ||
    normalized.startsWith("//")
  ) {
    throw new RecoveryError("ZIP contains an unsafe path", {
      status: "unsupported",
      code: "ZIP_PATH_REJECTED",
    });
  }
  return normalized;
}

function enforceArchivePathLimits(name, limits) {
  if (
    Buffer.byteLength(name, "utf8") > limits.maxPathLength ||
    name.split("/").filter(Boolean).length > limits.maxPathDepth
  ) {
    throw new RecoveryError("ZIP entry path exceeds safety limits", {
      status: "unsupported",
      code: "ZIP_PATH_LIMIT_EXCEEDED",
    });
  }
}

function localZip64Sizes(extra, compressedSize, uncompressedSize) {
  const needsUncompressed = uncompressedSize === 0xffffffff;
  const needsCompressed = compressedSize === 0xffffffff;
  let zip64 = null;
  let cursor = 0;
  while (cursor < extra.length) {
    if (cursor + 4 > extra.length) {
      throw new RecoveryError("ZIP local extra field is malformed", {
        status: "unsupported",
        code: "ZIP_FORMAT_INVALID",
      });
    }
    const headerId = extra.readUInt16LE(cursor);
    const dataSize = extra.readUInt16LE(cursor + 2);
    cursor += 4;
    if (cursor + dataSize > extra.length) {
      throw new RecoveryError("ZIP local extra field is truncated", {
        status: "unsupported",
        code: "ZIP_FORMAT_INVALID",
      });
    }
    if (headerId === 0x0001) {
      if (zip64) {
        throw new RecoveryError("ZIP local header has duplicate ZIP64 extra fields", {
          status: "unsupported",
          code: "ZIP_FORMAT_INVALID",
        });
      }
      zip64 = extra.subarray(cursor, cursor + dataSize);
    }
    cursor += dataSize;
  }
  if (!needsUncompressed && !needsCompressed) {
    return { compressedSize, uncompressedSize };
  }
  const expectedLength = 8 * Number(needsUncompressed) + 8 * Number(needsCompressed);
  if (!zip64 || zip64.length !== expectedLength) {
    throw new RecoveryError("ZIP local ZIP64 size data is missing or malformed", {
      status: "unsupported",
      code: "ZIP_FORMAT_INVALID",
    });
  }
  let zip64Cursor = 0;
  const readSize = () => {
    const value = zip64.readBigUInt64LE(zip64Cursor);
    zip64Cursor += 8;
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RecoveryError("ZIP64 size exceeds the supported safe integer range", {
        status: "unsupported",
        code: "ZIP64_UNSUPPORTED",
      });
    }
    return Number(value);
  };
  const effectiveUncompressedSize = needsUncompressed
    ? readSize()
    : uncompressedSize;
  const effectiveCompressedSize = needsCompressed
    ? readSize()
    : compressedSize;
  return {
    compressedSize: effectiveCompressedSize,
    uncompressedSize: effectiveUncompressedSize,
  };
}

async function readArchiveIndex(zipPath, limits) {
  const bytes = await readFile(resolve(zipPath));
  const endOffset = findEndRecord(bytes);
  const commentLength = bytes.readUInt16LE(endOffset + 20);
  if (endOffset + 22 + commentLength !== bytes.length) {
    throw new RecoveryError("ZIP end record is inconsistent", {
      status: "unsupported",
      code: "ZIP_FORMAT_INVALID",
    });
  }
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
  if (entryCount > limits.maxEntries) {
    throw new RecoveryError("ZIP contains too many entries", {
      status: "unsupported",
      code: "ZIP_ENTRY_LIMIT_EXCEEDED",
      diagnostics: { limit: limits.maxEntries },
    });
  }
  if (centralOffset + centralSize > endOffset) {
    throw new RecoveryError("ZIP central directory is truncated", {
      status: "unsupported",
      code: "ZIP_FORMAT_INVALID",
    });
  }
  const entries = [];
  const names = new Set();
  let declaredTotalBytes = 0;
  let cursor = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > centralOffset + centralSize || bytes.readUInt32LE(cursor) !== 0x02014b50) {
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
    if (cursor + 46 + nameLength + extraLength + commentLength > centralOffset + centralSize) {
      throw new RecoveryError("ZIP central entry is truncated", {
        status: "unsupported",
        code: "ZIP_FORMAT_INVALID",
      });
    }
    const name = safeArchivePath(
      bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8"),
    );
    enforceArchivePathLimits(name, limits);
    const targetIdentity = name.normalize("NFC").toLowerCase();
    if (names.has(targetIdentity)) {
      throw new RecoveryError("ZIP contains duplicate target paths", {
        status: "unsupported",
        code: "ZIP_DUPLICATE_PATH_REJECTED",
      });
    }
    names.add(targetIdentity);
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
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new RecoveryError("ZIP64 archives are not supported", {
        status: "unsupported",
        code: "ZIP64_UNSUPPORTED",
      });
    }
    if (uncompressedSize > limits.maxEntryBytes) {
      throw new RecoveryError("ZIP entry exceeds the uncompressed size limit", {
        status: "unsupported",
        code: "ZIP_ENTRY_SIZE_LIMIT_EXCEEDED",
        diagnostics: { limit: limits.maxEntryBytes },
      });
    }
    declaredTotalBytes += uncompressedSize;
    if (declaredTotalBytes > limits.maxTotalBytes) {
      throw new RecoveryError("ZIP exceeds the total uncompressed size limit", {
        status: "unsupported",
        code: "ZIP_TOTAL_SIZE_LIMIT_EXCEEDED",
        diagnostics: { limit: limits.maxTotalBytes },
      });
    }
    if (
      uncompressedSize > 0 &&
      (compressedSize === 0 || uncompressedSize / compressedSize > limits.maxCompressionRatio)
    ) {
      throw new RecoveryError("ZIP entry exceeds the compression ratio limit", {
        status: "unsupported",
        code: "ZIP_COMPRESSION_RATIO_EXCEEDED",
        diagnostics: { limit: limits.maxCompressionRatio },
      });
    }
    if (localOffset + 30 > bytes.length || bytes.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new RecoveryError("ZIP local entry is invalid", {
        status: "unsupported",
        code: "ZIP_FORMAT_INVALID",
      });
    }
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    if (localOffset + 30 + localNameLength + localExtraLength > bytes.length) {
      throw new RecoveryError("ZIP local entry is truncated", {
        status: "unsupported",
        code: "ZIP_FORMAT_INVALID",
      });
    }
    const localFlags = bytes.readUInt16LE(localOffset + 6);
    const localMethod = bytes.readUInt16LE(localOffset + 8);
    const localChecksum = bytes.readUInt32LE(localOffset + 14);
    const localCompressedSize = bytes.readUInt32LE(localOffset + 18);
    const localUncompressedSize = bytes.readUInt32LE(localOffset + 22);
    const localExtraOffset = localOffset + 30 + localNameLength;
    const localSizes = localZip64Sizes(
      bytes.subarray(localExtraOffset, localExtraOffset + localExtraLength),
      localCompressedSize,
      localUncompressedSize,
    );
    const localName = safeArchivePath(
      bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength).toString("utf8"),
    );
    if (
      localName !== name ||
      localFlags !== flags ||
      localMethod !== method ||
      localChecksum !== checksum ||
      localSizes.compressedSize !== compressedSize ||
      localSizes.uncompressedSize !== uncompressedSize
    ) {
      throw new RecoveryError("ZIP central and local headers disagree", {
        status: "unsupported",
        code: "ZIP_HEADER_MISMATCH",
      });
    }
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    if (dataOffset + compressedSize > bytes.length) {
      throw new RecoveryError("ZIP entry data is truncated", {
        status: "unsupported",
        code: "ZIP_FORMAT_INVALID",
      });
    }
    if (![0, 8].includes(method)) {
      throw new RecoveryError(`Unsupported ZIP compression method: ${method}`, {
        status: "unsupported",
        code: "ZIP_COMPRESSION_UNSUPPORTED",
      });
    }
    entries.push({ name, flags, method, checksum, compressedSize, uncompressedSize, dataOffset, unixMode });
  }
  if (cursor !== centralOffset + centralSize) {
    throw new RecoveryError("ZIP central directory size is inconsistent", {
      status: "unsupported",
      code: "ZIP_FORMAT_INVALID",
    });
  }
  return entries;
}

function integrityTransform(entry, limits, totals) {
  let checksum = 0xffffffff;
  let bytes = 0;
  const transform = new Transform({
    transform(chunk, encoding, callback) {
      bytes += chunk.length;
      totals.bytes += chunk.length;
      if (bytes > limits.maxEntryBytes || totals.bytes > limits.maxTotalBytes) {
        callback(new RecoveryError("ZIP extraction exceeded a size limit", {
          status: "unsupported",
          code: bytes > limits.maxEntryBytes
            ? "ZIP_ENTRY_SIZE_LIMIT_EXCEEDED"
            : "ZIP_TOTAL_SIZE_LIMIT_EXCEEDED",
        }));
        return;
      }
      for (const byte of chunk) checksum = crcTable[(checksum ^ byte) & 0xff] ^ (checksum >>> 8);
      callback(null, chunk);
    },
    flush(callback) {
      checksum = (checksum ^ 0xffffffff) >>> 0;
      if (bytes !== entry.uncompressedSize || checksum !== entry.checksum) {
        callback(new RecoveryError("ZIP entry integrity validation failed", {
          status: "failed",
          code: "ZIP_INTEGRITY_FAILED",
        }));
        return;
      }
      callback();
    },
  });
  return transform;
}

export async function extractZip(zipPath, destinationDirectory, options = {}) {
  const limits = { ...DEFAULT_ZIP_LIMITS, ...(options.limits ?? {}) };
  const entries = await readArchiveIndex(zipPath, limits);
  const destination = resolve(destinationDirectory);
  const destinationDetails = await stat(destination).catch(() => null);
  if (destinationDetails && !destinationDetails.isDirectory()) {
    throw new RecoveryError("ZIP destination is not a directory", {
      status: "needsInput",
      code: "ZIP_DESTINATION_INVALID",
    });
  }
  if (destinationDetails && (await readdir(destination)).length > 0) {
    throw new RecoveryError("ZIP destination is not empty", {
      status: "needsInput",
      code: "ZIP_DESTINATION_NOT_EMPTY",
      diagnostics: { safeToDelete: false },
    });
  }
  await mkdir(destination, { recursive: true, mode: 0o700 });
  const totals = { bytes: 0 };
  let extracted = 0;
  try {
    for (const entry of entries) {
      const outputPath = join(destination, ...entry.name.split("/"));
      if (entry.name.endsWith("/")) {
        await mkdir(outputPath, { recursive: true, mode: 0o700 });
        continue;
      }
      await mkdir(dirname(outputPath), { recursive: true, mode: 0o700 });
      const source = entry.compressedSize === 0
        ? Readable.from([])
        : createReadStream(resolve(zipPath), {
            start: entry.dataOffset,
            end: entry.dataOffset + entry.compressedSize - 1,
          });
      const stages = [source];
      if (entry.method === 8) stages.push(createInflateRaw());
      stages.push(
        integrityTransform(entry, limits, totals),
        createWriteStream(outputPath, { flags: "wx", mode: 0o600 }),
      );
      await pipeline(...stages);
      extracted += 1;
    }
  } catch (error) {
    if (!destinationDetails) {
      await rm(destination, { recursive: true, force: true });
    } else {
      for (const entry of await readdir(destination)) {
        await rm(join(destination, entry), { recursive: true, force: true });
      }
    }
    throw error;
  }
  return { destination, entries: extracted, totalBytes: totals.bytes };
}
