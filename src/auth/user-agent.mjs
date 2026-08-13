import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromiumBrowserCatalog } from "./browser-catalog.mjs";
import { currentPlatform, findExecutable, isExecutable } from "../core/platform.mjs";
import { RecoveryError } from "../core/errors.mjs";

export const FALLBACK_CHROMIUM_VERSION = "131.0.0.0";

export function parseBrowserVersion(value) {
  return String(value ?? "").match(/\b(\d+\.\d+(?:\.\d+){0,2})\b/)?.[1] ?? null;
}

export function chromiumUserAgent(version, platform = process.platform, product = "Chrome") {
  const platformToken = platform === "win32"
    ? "Windows NT 10.0; Win64; x64"
    : platform === "darwin"
      ? "Macintosh; Intel Mac OS X 10_15_7"
      : "X11; Linux x86_64";
  const chrome = `Chrome/${version}`;
  const suffix = product === "Edg" ? `${chrome} Safari/537.36 Edg/${version}` : `${chrome} Safari/537.36`;
  return `Mozilla/5.0 (${platformToken}) AppleWebKit/537.36 (KHTML, like Gecko) ${suffix}`;
}

async function versionFor(browser, platform, adapters) {
  if (platform.platform === "darwin" && browser.appBundle) {
    const plist = join(browser.appBundle, "Contents", "Info.plist");
    if (adapters.readMacVersion) return adapters.readMacVersion(plist, browser);
    try {
      const text = await readFile(plist, "utf8");
      return text.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/)?.[1] ?? null;
    } catch {
      return null;
    }
  }
  if (platform.platform === "win32" && adapters.readWindowsVersion) {
    return adapters.readWindowsVersion(browser);
  }
  if (platform.platform === "win32") {
    const registryKeys = {
      edge: ["HKCU\\Software\\Microsoft\\Edge\\BLBeacon", "HKLM\\Software\\Microsoft\\Edge\\BLBeacon"],
      chrome: ["HKCU\\Software\\Google\\Chrome\\BLBeacon", "HKLM\\Software\\Google\\Chrome\\BLBeacon"],
      brave: ["HKCU\\Software\\BraveSoftware\\Brave-Browser\\BLBeacon", "HKLM\\Software\\BraveSoftware\\Brave-Browser\\BLBeacon"],
      chromium: [],
    }[browser.id] ?? [];
    const run = adapters.spawnSync ?? spawnSync;
    for (const key of registryKeys) {
      const result = run("reg", ["query", key, "/v", "version"], {
        encoding: "utf8",
        windowsHide: true,
      });
      const version = parseBrowserVersion(`${result.stdout ?? ""} ${result.stderr ?? ""}`);
      if (result.status === 0 && version) return version;
    }
    const powershell = await (adapters.findExecutable ?? findExecutable)(["powershell", "pwsh"]);
    if (powershell) {
      for (const candidate of browser.binaries ?? []) {
        if (!(await (adapters.isExecutable ?? isExecutable)(candidate))) continue;
        const escaped = candidate.replaceAll("'", "''");
        const result = run(powershell, [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `(Get-Item -LiteralPath '${escaped}').VersionInfo.ProductVersion`,
        ], { encoding: "utf8", windowsHide: true });
        const version = parseBrowserVersion(`${result.stdout ?? ""} ${result.stderr ?? ""}`);
        if (result.status === 0 && version) return version;
      }
    }
    return null;
  }
  let executable = null;
  for (const candidate of browser.binaries ?? []) {
    if (await (adapters.isExecutable ?? isExecutable)(candidate)) {
      executable = candidate;
      break;
    }
  }
  executable ??= await (adapters.findExecutable ?? findExecutable)(browser.commands ?? []);
  if (!executable) return null;
  const result = (adapters.spawnSync ?? spawnSync)(executable, ["--version"], {
    encoding: "utf8",
    windowsHide: true,
  });
  return parseBrowserVersion(`${result.stdout ?? ""} ${result.stderr ?? ""}`);
}

export async function discoverUserAgents(options = {}) {
  const platform = options.platform ?? currentPlatform();
  const candidates = [];
  for (const browser of chromiumBrowserCatalog(platform)) {
    const version = parseBrowserVersion(await versionFor(browser, platform, options.adapters ?? {}));
    if (!version) continue;
    candidates.push({
      id: `${browser.id}:${version}`,
      name: browser.name,
      browser: browser.id,
      version,
      source: `${platform.platform}-installed-browser`,
      platform: platform.platform,
      value: chromiumUserAgent(version, platform.platform, browser.product),
    });
  }
  return candidates;
}

export async function resolveUserAgent(options = {}) {
  if (options.userAgent) {
    if (/[\u0000-\u001f\u007f]/.test(options.userAgent)) {
      throw new RecoveryError("Custom User-Agent is invalid", {
        status: "needsInput",
        code: "USER_AGENT_INVALID",
      });
    }
    return { value: options.userAgent, source: "custom", browser: null, version: null };
  }
  const candidates = options.candidates ?? await discoverUserAgents(options);
  if (options.userAgentBrowser) {
    const selected = candidates.find((candidate) =>
      candidate.id === options.userAgentBrowser || candidate.browser === options.userAgentBrowser,
    );
    if (!selected) {
      throw new RecoveryError("Selected User-Agent browser is unavailable", {
        status: "needsInput",
        code: "USER_AGENT_BROWSER_UNAVAILABLE",
        diagnostics: { candidateId: options.userAgentBrowser },
      });
    }
    return { ...selected, source: "selected-browser" };
  }
  if (options.credentialUserAgent?.value) return options.credentialUserAgent;
  if (candidates[0]) return { ...candidates[0], source: "auto" };
  return {
    value: chromiumUserAgent(FALLBACK_CHROMIUM_VERSION, options.platform?.platform ?? process.platform),
    source: "fallback",
    browser: "chromium",
    version: FALLBACK_CHROMIUM_VERSION,
  };
}
