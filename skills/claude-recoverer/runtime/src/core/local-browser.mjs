import { spawn } from "node:child_process";

export function openLocalUrl(url, options = {}) {
  const platform = options.platform ?? process.platform;
  const command = platform === "darwin"
    ? ["open", [url]]
    : platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : ["xdg-open", [url]];
  try {
    const child = (options.spawn ?? spawn)(command[0], command[1], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref?.();
    return true;
  } catch {
    return false;
  }
}
