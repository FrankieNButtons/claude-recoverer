import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { extractZip, packDirectory } from "../../src/packages/archive.mjs";

test("pure Node ZIP packs and extracts Unicode package paths", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-zip-"));
  const source = join(temporary, "恢复包");
  const zip = join(temporary, "package.zip");
  const extracted = join(temporary, "extracted");
  try {
    await mkdir(join(source, "nested"), { recursive: true });
    await writeFile(join(source, "manifest.json"), '{"ok":true}\n');
    await writeFile(join(source, "nested", "知识.txt"), "synthetic\n");
    const packed = await packDirectory(source, zip);
    assert.equal(packed.entries, 2);
    assert.match(packed.sha256, /^[0-9a-f]{64}$/);
    const unpacked = await extractZip(zip, extracted);
    assert.equal(unpacked.entries, 2);
    assert.equal(
      await readFile(join(extracted, "恢复包", "nested", "知识.txt"), "utf8"),
      "synthetic\n",
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

async function syntheticArchive(temporary, files, name = "safe") {
  const source = join(temporary, name);
  await mkdir(source, { recursive: true });
  for (const [file, value] of Object.entries(files)) {
    await mkdir(join(source, file, ".."), { recursive: true });
    await writeFile(join(source, file), value);
  }
  const zip = join(temporary, `${name}.zip`);
  await packDirectory(source, zip);
  return zip;
}

function replaceAllSameLength(buffer, before, after) {
  assert.equal(Buffer.byteLength(before), Buffer.byteLength(after));
  let cursor = 0;
  while ((cursor = buffer.indexOf(before, cursor, "utf8")) >= 0) {
    buffer.write(after, cursor, "utf8");
    cursor += Buffer.byteLength(after);
  }
}

function zip64Extra(payload, declaredLength = payload.length) {
  const extra = Buffer.alloc(4 + payload.length);
  extra.writeUInt16LE(0x0001, 0);
  extra.writeUInt16LE(declaredLength, 2);
  payload.copy(extra, 4);
  return extra;
}

function uint64Payload(values) {
  const payload = Buffer.alloc(values.length * 8);
  values.forEach((value, index) => {
    payload.writeBigUInt64LE(BigInt(value), index * 8);
  });
  return payload;
}

function withLocalExtra(archive, options = {}) {
  const originalCentral = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  const originalEnd = archive.indexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(originalCentral > 0 && originalEnd > originalCentral);
  const localNameLength = archive.readUInt16LE(26);
  const localExtraLength = archive.readUInt16LE(28);
  const dataOffset = 30 + localNameLength + localExtraLength;
  const extra = options.extra ?? Buffer.alloc(0);
  const modified = Buffer.concat([
    archive.subarray(0, dataOffset),
    extra,
    archive.subarray(dataOffset),
  ]);
  modified.writeUInt16LE(localExtraLength + extra.length, 28);
  if (options.compressedSentinel) modified.writeUInt32LE(0xffffffff, 18);
  if (options.uncompressedSentinel) modified.writeUInt32LE(0xffffffff, 22);
  const end = originalEnd + extra.length;
  modified.writeUInt32LE(originalCentral + extra.length, end + 16);
  return modified;
}

async function oneFileZip64Fixture(temporary, name, options = {}) {
  const originalPath = await syntheticArchive(
    temporary,
    { "file.txt": "synthetic ZIP64 content\n" },
    name,
  );
  const original = await readFile(originalPath);
  const central = original.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  const compressedSize = original.readUInt32LE(central + 20);
  const uncompressedSize = original.readUInt32LE(central + 24);
  const payloadValues = options.payloadValues ?? [
    ...(options.uncompressedSentinel ? [uncompressedSize] : []),
    ...(options.compressedSentinel ? [compressedSize] : []),
  ];
  const extra = options.extra ?? zip64Extra(
    uint64Payload(payloadValues),
    options.declaredLength,
  );
  const bytes = withLocalExtra(original, {
    compressedSentinel: options.compressedSentinel,
    uncompressedSentinel: options.uncompressedSentinel,
    extra,
  });
  const zip = join(temporary, `${name}-zip64.zip`);
  await writeFile(zip, bytes);
  return { zip, compressedSize, uncompressedSize };
}

test("ZIP extraction rejects traversal, duplicate targets, encryption, links, and header mismatch", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-zip-negative-"));
  try {
    const base = await syntheticArchive(temporary, { "file.txt": "synthetic\n" });
    const original = await readFile(base);
    const cases = [];

    const traversal = Buffer.from(original);
    replaceAllSameLength(traversal, "safe/file.txt", "../x/file.txt");
    cases.push([traversal, "ZIP_PATH_REJECTED"]);

    const encrypted = Buffer.from(original);
    const local = encrypted.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const central = encrypted.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    encrypted.writeUInt16LE(encrypted.readUInt16LE(local + 6) | 1, local + 6);
    encrypted.writeUInt16LE(encrypted.readUInt16LE(central + 8) | 1, central + 8);
    cases.push([encrypted, "ZIP_ENCRYPTION_UNSUPPORTED"]);

    const symlink = Buffer.from(original);
    symlink.writeUInt32LE((0o120777 << 16) >>> 0, central + 38);
    cases.push([symlink, "ZIP_SYMLINK_REJECTED"]);

    const mismatch = Buffer.from(original);
    mismatch.writeUInt16LE(0, central + 10);
    cases.push([mismatch, "ZIP_HEADER_MISMATCH"]);

    for (let index = 0; index < cases.length; index += 1) {
      const [bytes, expected] = cases[index];
      const zip = join(temporary, `bad-${index}.zip`);
      await writeFile(zip, bytes);
      await assert.rejects(
        extractZip(zip, join(temporary, `bad-${index}-out`)),
        (error) => error.code === expected,
      );
    }

    const duplicateSource = join(temporary, "duplicate");
    await mkdir(duplicateSource);
    await writeFile(join(duplicateSource, "aa.txt"), "a");
    await writeFile(join(duplicateSource, "bb.txt"), "b");
    const duplicateZip = join(temporary, "duplicate.zip");
    await packDirectory(duplicateSource, duplicateZip, { keepParent: false });
    const duplicate = await readFile(duplicateZip);
    replaceAllSameLength(duplicate, "bb.txt", "aa.txt");
    await writeFile(duplicateZip, duplicate);
    await assert.rejects(
      extractZip(duplicateZip, join(temporary, "duplicate-out")),
      (error) => error.code === "ZIP_DUPLICATE_PATH_REJECTED",
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("ZIP extraction enforces entry, byte, ratio, truncation, and no-overwrite limits", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-zip-limits-"));
  try {
    const zip = await syntheticArchive(temporary, { "large.txt": "x".repeat(4096) });
    const expectations = [
      [{ maxEntries: 0 }, "ZIP_ENTRY_LIMIT_EXCEEDED"],
      [{ maxEntryBytes: 10 }, "ZIP_ENTRY_SIZE_LIMIT_EXCEEDED"],
      [{ maxTotalBytes: 10 }, "ZIP_TOTAL_SIZE_LIMIT_EXCEEDED"],
      [{ maxCompressionRatio: 2 }, "ZIP_COMPRESSION_RATIO_EXCEEDED"],
    ];
    for (let index = 0; index < expectations.length; index += 1) {
      const [limits, code] = expectations[index];
      await assert.rejects(
        extractZip(zip, join(temporary, `limit-${index}`), { limits }),
        (error) => error.code === code,
      );
    }
    const truncated = join(temporary, "truncated.zip");
    const bytes = await readFile(zip);
    await writeFile(truncated, bytes.subarray(0, bytes.length - 8));
    await assert.rejects(
      extractZip(truncated, join(temporary, "truncated-out")),
      (error) => error.code === "ZIP_FORMAT_INVALID",
    );
    await assert.rejects(
      packDirectory(join(temporary, "safe"), zip),
      (error) => error.code === "EEXIST" || error.cause?.code === "EEXIST",
    );
    assert.ok((await stat(zip)).isFile());
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("local ZIP64 size placeholders use valid 0x0001 sizes before central comparison", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-local-zip64-"));
  try {
    const { zip } = await oneFileZip64Fixture(temporary, "both", {
      compressedSentinel: true,
      uncompressedSentinel: true,
    });
    const destination = join(temporary, "both-output");
    const result = await extractZip(zip, destination);
    assert.equal(result.entries, 1);
    assert.equal(
      await readFile(join(destination, "both", "file.txt"), "utf8"),
      "synthetic ZIP64 content\n",
    );

    for (const field of ["compressed", "uncompressed"]) {
      const fixture = await oneFileZip64Fixture(temporary, `only-${field}`, {
        compressedSentinel: field === "compressed",
        uncompressedSentinel: field === "uncompressed",
      });
      const output = join(temporary, `only-${field}-output`);
      await extractZip(fixture.zip, output);
      assert.equal(
        await readFile(join(output, `only-${field}`, "file.txt"), "utf8"),
        "synthetic ZIP64 content\n",
      );
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("local ZIP64 placeholders reject missing, short, mismatched, unsafe, duplicate, and malformed data", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-local-zip64-invalid-"));
  try {
    const sourcePath = await syntheticArchive(
      temporary,
      { "file.txt": "synthetic ZIP64 content\n" },
      "base",
    );
    const original = await readFile(sourcePath);
    const central = original.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    const compressedSize = original.readUInt32LE(central + 20);
    const uncompressedSize = original.readUInt32LE(central + 24);
    const validPayload = uint64Payload([uncompressedSize, compressedSize]);
    const invalid = [
      [withLocalExtra(original, {
        compressedSentinel: true, uncompressedSentinel: true,
      }), "ZIP_FORMAT_INVALID"],
      [withLocalExtra(original, {
        compressedSentinel: true, uncompressedSentinel: true,
        extra: zip64Extra(uint64Payload([uncompressedSize])),
      }), "ZIP_FORMAT_INVALID"],
      [withLocalExtra(original, {
        compressedSentinel: true, uncompressedSentinel: true,
        extra: zip64Extra(uint64Payload([uncompressedSize, compressedSize + 1])),
      }), "ZIP_HEADER_MISMATCH"],
      [withLocalExtra(original, {
        compressedSentinel: true, uncompressedSentinel: true,
        extra: zip64Extra(uint64Payload([
          BigInt(Number.MAX_SAFE_INTEGER) + 1n,
          compressedSize,
        ])),
      }), "ZIP64_UNSUPPORTED"],
      [withLocalExtra(original, {
        compressedSentinel: true, uncompressedSentinel: true,
        extra: Buffer.concat([zip64Extra(validPayload), zip64Extra(validPayload)]),
      }), "ZIP_FORMAT_INVALID"],
      [withLocalExtra(original, {
        compressedSentinel: true, uncompressedSentinel: true,
        extra: zip64Extra(uint64Payload([uncompressedSize]), 16),
      }), "ZIP_FORMAT_INVALID"],
    ];
    for (let index = 0; index < invalid.length; index += 1) {
      const [bytes, code] = invalid[index];
      const zip = join(temporary, `invalid-${index}.zip`);
      await writeFile(zip, bytes);
      await assert.rejects(
        extractZip(zip, join(temporary, `invalid-${index}-output`)),
        (error) => error.code === code,
      );
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
