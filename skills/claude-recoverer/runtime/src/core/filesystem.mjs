import { access, mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { dirname } from "node:path";

export async function pathExists(path) {
  try {
    await access(path, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

export async function writeFileAtomic(destination, bytes, options = {}) {
  await mkdir(dirname(destination), { recursive: true });
  if (!options.force && (await pathExists(destination))) {
    throw new Error(`Destination already exists: ${destination}`);
  }
  const temporary = `${destination}.part-${process.pid}-${Date.now()}`;
  try {
    await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
    if (options.force && (await pathExists(destination))) {
      await unlink(destination);
    }
    await rename(temporary, destination);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}
