import { constants as fsConstants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";

export function currentPlatform() {
  return {
    platform: process.platform,
    arch: process.arch,
    home: process.env.USERPROFILE ?? process.env.HOME ?? "",
    localAppData: process.env.LOCALAPPDATA ?? "",
    appData: process.env.APPDATA ?? "",
    programFiles: process.env.ProgramFiles ?? "",
    programFilesX86: process.env["ProgramFiles(x86)"] ?? "",
  };
}

export async function isExecutable(path) {
  if (!path) return false;
  try {
    await access(
      path,
      process.platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK,
    );
    return true;
  } catch {
    return false;
  }
}

export async function findExecutable(names, envPath = process.env.PATH ?? "") {
  const extensions =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT")
          .split(";")
          .filter(Boolean)
      : [""];
  for (const directory of envPath.split(delimiter).filter(Boolean)) {
    for (const name of names) {
      for (const extension of extensions) {
        const candidate = resolve(directory, `${name}${extension}`);
        if (await isExecutable(candidate)) return candidate;
      }
    }
  }
  return null;
}

export function platformPath(...parts) {
  return join(...parts.filter(Boolean));
}
