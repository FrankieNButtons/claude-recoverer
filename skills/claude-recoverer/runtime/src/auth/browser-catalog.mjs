import { join } from "node:path";

export function chromiumBrowserCatalog(platform) {
  const { home, localAppData, programFiles, programFilesX86 } = platform;
  const shared = [
    { id: "chrome", name: "Google Chrome", product: "Chrome" },
    { id: "edge", name: "Microsoft Edge", product: "Edg" },
    { id: "brave", name: "Brave", product: "Chrome" },
    { id: "chromium", name: "Chromium", product: "Chrome" },
  ];
  if (platform.platform === "darwin") {
    const rows = {
      edge: ["Microsoft Edge", "Microsoft Edge", "Microsoft Edge"],
      chrome: ["Google Chrome", "Google Chrome", "Google/Chrome"],
      brave: ["Brave Browser", "Brave Browser", "BraveSoftware/Brave-Browser"],
      chromium: ["Chromium", "Chromium", "Chromium"],
    };
    return shared.map((browser) => ({
      ...browser,
      userDataDir: join(home, "Library/Application Support", rows[browser.id][2]),
      binaries: [`/Applications/${rows[browser.id][0]}.app/Contents/MacOS/${rows[browser.id][1]}`],
      commands: [],
      appBundle: `/Applications/${rows[browser.id][0]}.app`,
    }));
  }
  if (platform.platform === "linux") {
    const rows = {
      edge: [".config/microsoft-edge", ["microsoft-edge", "microsoft-edge-stable"]],
      chrome: [".config/google-chrome", ["google-chrome", "google-chrome-stable"]],
      brave: [".config/BraveSoftware/Brave-Browser", ["brave-browser", "brave"]],
      chromium: [".config/chromium", ["chromium", "chromium-browser"]],
    };
    return shared.map((browser) => ({
      ...browser,
      userDataDir: join(home, rows[browser.id][0]),
      binaries: [],
      commands: rows[browser.id][1],
    }));
  }
  if (platform.platform === "win32") {
    const rows = {
      edge: ["Microsoft/Edge/User Data", "Microsoft/Edge/Application/msedge.exe", ["msedge"]],
      chrome: ["Google/Chrome/User Data", "Google/Chrome/Application/chrome.exe", ["chrome"]],
      brave: ["BraveSoftware/Brave-Browser/User Data", "BraveSoftware/Brave-Browser/Application/brave.exe", ["brave"]],
      chromium: ["Chromium/User Data", "Chromium/Application/chrome.exe", ["chromium"]],
    };
    return shared.map((browser) => ({
      ...browser,
      userDataDir: join(localAppData, rows[browser.id][0]),
      binaries: [localAppData, programFiles, programFilesX86]
        .filter(Boolean)
        .map((root) => join(root, rows[browser.id][1])),
      commands: rows[browser.id][2],
    }));
  }
  return [];
}
