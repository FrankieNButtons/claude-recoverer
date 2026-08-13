import {
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { RecoveryError, safeErrorResult } from "../core/errors.mjs";
import { pathExists } from "../core/filesystem.mjs";

function timestampSlug(now) {
  return new Date(now()).toISOString().replace(/[-:]/g, "").replace(/\..+/, "Z");
}

function destinationDiagnostics(destination) {
  return {
    destination,
    suggestedDestination: join(
      dirname(destination),
      `${basename(destination)}-${timestampSlug(Date.now)}`,
    ),
    nextActions: [
      "Choose a new --bundle-dir path",
      "Use --destination-parent to allocate a unique package directory",
    ],
    safeToDelete: false,
  };
}

async function preserveFailedStage(stageDir, destination, error, now) {
  const entries = await readdir(stageDir).catch(() => []);
  if (entries.length === 0) {
    await rm(stageDir, { recursive: true, force: true });
    return null;
  }
  await unlink(join(stageDir, "manifest.json")).catch(() => {});
  const failedDir = join(
    dirname(destination),
    `.${basename(destination)}.failed-${timestampSlug(now)}`,
  );
  await rename(stageDir, failedDir);
  await writeFile(join(failedDir, "failure.json"), `${JSON.stringify({
    failedAt: new Date(now()).toISOString(),
    phase: "prepare",
    error: safeErrorResult(error),
  }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  return failedDir;
}

export async function stageDirectoryTransaction(options) {
  const destination = resolve(options.destination);
  const parent = dirname(destination);
  const now = options.now ?? Date.now;
  await mkdir(parent, { recursive: true });

  const destinationExists = await pathExists(destination);
  if (destinationExists && !options.force) {
    const entries = await readdir(destination).catch(() => ["not-a-directory"]);
    if (entries.length > 0) {
      throw new RecoveryError("Destination directory is not empty", {
        status: "needsInput",
        code: "PACKAGE_DESTINATION_NOT_EMPTY",
        diagnostics: destinationDiagnostics(destination),
      });
    }
  }

  const stageDir = await mkdtemp(join(parent, `.${basename(destination)}.staging-`));
  let backupDir = null;
  let committed = false;
  try {
    const value = await options.build(stageDir);
    const validation = await options.validate(stageDir, value);
    if (!validation?.ok) {
      throw new RecoveryError("Staged package validation failed", {
        code: "PACKAGE_STAGING_VALIDATION_FAILED",
        diagnostics: { errors: validation?.errors ?? [] },
      });
    }

    if (await pathExists(destination)) {
      if (options.force) {
        backupDir = join(
          parent,
          `.${basename(destination)}.backup-${timestampSlug(now)}`,
        );
        await rename(destination, backupDir);
      } else {
        const entries = await readdir(destination).catch(() => ["not-a-directory"]);
        if (entries.length > 0) {
          throw new RecoveryError("Destination changed during preparation", {
            status: "needsInput",
            code: "PACKAGE_DESTINATION_CHANGED",
            diagnostics: destinationDiagnostics(destination),
          });
        }
        await rm(destination, { recursive: true, force: true });
      }
    }
    try {
      await rename(stageDir, destination);
      committed = true;
    } catch (error) {
      if (backupDir && !(await pathExists(destination))) {
        await rename(backupDir, destination);
        backupDir = null;
      }
      throw error;
    }
    if (backupDir) {
      await rm(backupDir, { recursive: true, force: true });
      backupDir = null;
    }
    return { value, validation, destination };
  } catch (error) {
    if (!committed && (await pathExists(stageDir))) {
      const failedDir = await preserveFailedStage(stageDir, destination, error, now)
        .catch(async () => {
          await rm(stageDir, { recursive: true, force: true });
          return null;
        });
      if (failedDir && error instanceof RecoveryError) {
        error.diagnostics = { ...error.diagnostics, failedStage: failedDir };
      }
    }
    throw error;
  }
}
