import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { extractZip } from "./archive.mjs";
import { RecoveryError } from "../core/errors.mjs";

async function findExportRoots(root, options = {}) {
  const matches = [];
  const maxDepth = options.maxDepth ?? 4;
  async function visit(directory, depth) {
    if (depth > maxDepth) return;
    const entries = await readdir(directory, { withFileTypes: true });
    if (entries.some((entry) => entry.isFile() && entry.name === "conversations.json")) {
      matches.push(directory);
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) await visit(join(directory, entry.name), depth + 1);
    }
  }
  await visit(root, 0);
  return matches;
}

export async function openExportSource(options = {}) {
  const exportZip = options.exportZip ?? options.exportArchivePath;
  if (options.exportDir) {
    const root = resolve(options.exportDir);
    const details = await stat(root).catch(() => null);
    if (!details?.isDirectory()) {
      throw new RecoveryError("Export directory is invalid", {
        status: "needsInput",
        code: "EXPORT_DIRECTORY_INVALID",
      });
    }
    if (exportZip) {
      const archiveDetails = await stat(resolve(exportZip)).catch(() => null);
      if (!archiveDetails?.isFile()) {
        throw new RecoveryError("Export ZIP is invalid", {
          status: "needsInput",
          code: "EXPORT_ZIP_INVALID",
        });
      }
    }
    return {
      type: "directory",
      root,
      archivePath: exportZip ? resolve(exportZip) : null,
      diagnostics: { temporary: false, rootName: basename(root) },
      cleanup: async () => {},
    };
  }
  if (!exportZip) {
    throw new RecoveryError("An export directory or ZIP is required", {
      status: "needsInput",
      code: "EXPORT_SOURCE_REQUIRED",
    });
  }
  const archivePath = resolve(exportZip);
  const details = await stat(archivePath).catch(() => null);
  if (!details?.isFile()) {
    throw new RecoveryError("Export ZIP is invalid", {
      status: "needsInput",
      code: "EXPORT_ZIP_INVALID",
    });
  }
  const temporary = await mkdtemp(join(tmpdir(), "claude-recoverer-export-"));
  try {
    const extraction = await extractZip(archivePath, temporary, options.archiveOptions);
    const roots = await findExportRoots(temporary, options);
    if (roots.length === 0) {
      throw new RecoveryError("ZIP contains no Claude export root", {
        status: "needsInput",
        code: "EXPORT_ROOT_NOT_FOUND",
        diagnostics: { extractedEntries: extraction.entries },
      });
    }
    if (roots.length > 1) {
      throw new RecoveryError("ZIP contains multiple Claude export roots", {
        status: "needsInput",
        code: "EXPORT_ROOT_AMBIGUOUS",
        diagnostics: { candidateCount: roots.length },
      });
    }
    let cleaned = false;
    return {
      type: "zip",
      root: roots[0],
      archivePath,
      diagnostics: {
        temporary: true,
        rootName: basename(roots[0]),
        extractedEntries: extraction.entries,
        extractedBytes: extraction.totalBytes,
      },
      cleanup: async () => {
        if (cleaned) return;
        cleaned = true;
        await rm(temporary, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
}

export async function withExportSource(options, operation) {
  const source = await openExportSource(options);
  try {
    return await operation(source);
  } finally {
    await source.cleanup();
  }
}
