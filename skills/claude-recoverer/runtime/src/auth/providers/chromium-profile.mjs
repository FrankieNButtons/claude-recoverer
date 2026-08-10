import { spawn } from "node:child_process";
import {
  access,
  copyFile,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AuthProvider } from "../contracts.mjs";
import { CdpClient, fetchCdpTargets } from "../cdp-client.mjs";
import { createClaudeSession } from "../claude-session.mjs";
import { RecoveryError } from "../../core/errors.mjs";
import {
  currentPlatform,
  findExecutable,
  isExecutable,
} from "../../core/platform.mjs";

function delay(milliseconds) {
  return new Promise((accept) => setTimeout(accept, milliseconds));
}

function browserDefinitions(platform = currentPlatform()) {
  const { home, localAppData, programFiles, programFilesX86 } = platform;
  if (platform.platform === "darwin") {
    return [
      {
        id: "chrome",
        name: "Google Chrome",
        userDataDir: join(home, "Library/Application Support/Google/Chrome"),
        binaries: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
        commands: [],
      },
      {
        id: "edge",
        name: "Microsoft Edge",
        userDataDir: join(home, "Library/Application Support/Microsoft Edge"),
        binaries: ["/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"],
        commands: [],
      },
      {
        id: "brave",
        name: "Brave",
        userDataDir: join(home, "Library/Application Support/BraveSoftware/Brave-Browser"),
        binaries: ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"],
        commands: [],
      },
      {
        id: "chromium",
        name: "Chromium",
        userDataDir: join(home, "Library/Application Support/Chromium"),
        binaries: ["/Applications/Chromium.app/Contents/MacOS/Chromium"],
        commands: [],
      },
    ];
  }
  if (platform.platform === "linux") {
    return [
      {
        id: "chrome",
        name: "Google Chrome",
        userDataDir: join(home, ".config/google-chrome"),
        binaries: [],
        commands: ["google-chrome", "google-chrome-stable"],
      },
      {
        id: "edge",
        name: "Microsoft Edge",
        userDataDir: join(home, ".config/microsoft-edge"),
        binaries: [],
        commands: ["microsoft-edge", "microsoft-edge-stable"],
      },
      {
        id: "brave",
        name: "Brave",
        userDataDir: join(home, ".config/BraveSoftware/Brave-Browser"),
        binaries: [],
        commands: ["brave-browser", "brave"],
      },
      {
        id: "chromium",
        name: "Chromium",
        userDataDir: join(home, ".config/chromium"),
        binaries: [],
        commands: ["chromium", "chromium-browser"],
      },
    ];
  }
  if (platform.platform === "win32") {
    return [
      {
        id: "chrome",
        name: "Google Chrome",
        userDataDir: join(localAppData, "Google/Chrome/User Data"),
        binaries: [
          join(programFiles, "Google/Chrome/Application/chrome.exe"),
          join(programFilesX86, "Google/Chrome/Application/chrome.exe"),
        ],
        commands: ["chrome"],
      },
      {
        id: "edge",
        name: "Microsoft Edge",
        userDataDir: join(localAppData, "Microsoft/Edge/User Data"),
        binaries: [
          join(programFiles, "Microsoft/Edge/Application/msedge.exe"),
          join(programFilesX86, "Microsoft/Edge/Application/msedge.exe"),
        ],
        commands: ["msedge"],
      },
      {
        id: "brave",
        name: "Brave",
        userDataDir: join(localAppData, "BraveSoftware/Brave-Browser/User Data"),
        binaries: [join(programFiles, "BraveSoftware/Brave-Browser/Application/brave.exe")],
        commands: ["brave"],
      },
      {
        id: "chromium",
        name: "Chromium",
        userDataDir: join(localAppData, "Chromium/User Data"),
        binaries: [],
        commands: ["chromium"],
      },
    ];
  }
  return [];
}

async function exists(path) {
  try {
    await access(path, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function resolveBinary(definition) {
  for (const candidate of definition.binaries.filter(Boolean)) {
    if (await isExecutable(candidate)) return candidate;
  }
  return findExecutable(definition.commands);
}

async function profileNames(userDataDir) {
  if (!(await exists(userDataDir))) return [];
  const entries = await readdir(userDataDir, { withFileTypes: true });
  return entries
    .filter(
      (entry) =>
        entry.isDirectory() &&
        (entry.name === "Default" || /^Profile \d+$/.test(entry.name)),
    )
    .map((entry) => entry.name)
    .sort((left, right) =>
      left === "Default" ? -1 : right === "Default" ? 1 : left.localeCompare(right),
    );
}

async function hasCookieDatabase(userDataDir, profile) {
  return (
    (await exists(join(userDataDir, profile, "Network", "Cookies"))) ||
    (await exists(join(userDataDir, profile, "Cookies")))
  );
}

export async function discoverChromiumProfiles(options = {}) {
  const results = [];
  for (const definition of browserDefinitions(options.platform)) {
    const binary = await resolveBinary(definition);
    if (!binary) continue;
    for (const profile of await profileNames(definition.userDataDir)) {
      if (!(await hasCookieDatabase(definition.userDataDir, profile))) continue;
      results.push(
        new ChromiumProfileAuthProvider({
          definition,
          binary,
          profile,
        }),
      );
    }
  }
  return results;
}

async function copyIfPresent(source, destination) {
  if (!(await exists(source))) return false;
  await mkdir(dirname(destination), { recursive: true });
  await copyFile(source, destination);
  return true;
}

async function cloneProfile(provider) {
  const root = await mkdtemp(join(tmpdir(), "claude-recoverer-browser-"));
  const profile = provider.profile;
  const mappings = [
    ["Local State", "Local State"],
    [`${profile}/Preferences`, `${profile}/Preferences`],
    [`${profile}/Secure Preferences`, `${profile}/Secure Preferences`],
    [`${profile}/Cookies`, `${profile}/Cookies`],
    [`${profile}/Cookies-journal`, `${profile}/Cookies-journal`],
    [`${profile}/Network/Cookies`, `${profile}/Network/Cookies`],
    [`${profile}/Network/Cookies-journal`, `${profile}/Network/Cookies-journal`],
  ];
  let copiedCookies = false;
  for (const [source, destination] of mappings) {
    const copied = await copyIfPresent(
      join(provider.definition.userDataDir, source),
      join(root, destination),
    );
    if (copied && source.endsWith("Cookies")) copiedCookies = true;
  }
  if (!copiedCookies) {
    await rm(root, { recursive: true, force: true });
    throw new RecoveryError("Browser profile has no compatible Cookie database", {
      status: "unsupported",
      code: "BROWSER_COOKIE_DATABASE_MISSING",
    });
  }
  return root;
}

async function reservePort() {
  const server = createServer();
  await new Promise((accept, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", accept);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : null;
  await new Promise((accept) => server.close(accept));
  if (!port) throw new Error("Could not reserve a local CDP port");
  return port;
}

async function waitForClaudeTarget(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const result = await fetchCdpTargets(
        `http://127.0.0.1:${port}`,
        Math.min(timeoutMs, 1000),
      );
      const page = result.targets.find(
        (target) =>
          target.type === "page" &&
          target.url?.startsWith("https://claude.ai/") &&
          target.webSocketDebuggerUrl,
      );
      if (page) return page;
    } catch {
      // The temporary browser is still starting.
    }
    await delay(250);
  }
  throw new RecoveryError("Temporary browser did not expose claude.ai", {
    status: "unauthenticated",
    code: "BROWSER_CLAUDE_PAGE_TIMEOUT",
  });
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  const stopped = await Promise.race([
    new Promise((accept) => child.once("exit", () => accept(true))),
    delay(3000).then(() => false),
  ]);
  if (!stopped && child.exitCode === null) {
    child.kill("SIGKILL");
    const killed = await Promise.race([
      new Promise((accept) => child.once("exit", () => accept(true))),
      delay(2000).then(() => false),
    ]);
    if (!killed && child.exitCode === null) {
      throw new RecoveryError("Temporary browser did not stop", {
        status: "cleanupIncomplete",
        code: "BROWSER_PROCESS_CLEANUP_INCOMPLETE",
      });
    }
  }
}

async function removeTemporaryProfile(path) {
  await rm(path, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 200,
  });
}

export class ChromiumProfileAuthProvider extends AuthProvider {
  constructor(options) {
    super({
      id: `chromium-profile:${options.definition.id}:${encodeURIComponent(options.profile)}`,
      kind: "chromium-profile",
      state: "available",
      browser: options.definition.name,
      profile: options.profile,
      capabilities: ["temporary-profile", "runtime-cookies"],
      experimental: false,
    });
    this.definition = options.definition;
    this.binary = options.binary;
    this.profile = options.profile;
  }

  async authorize(options = {}) {
    const timeoutMs = options.timeoutMs ?? 30000;
    const temporaryProfile = await cloneProfile(this);
    let child = null;
    let client = null;
    try {
      const port = await reservePort();
      child = spawn(
        this.binary,
        [
          `--remote-debugging-port=${port}`,
          `--user-data-dir=${temporaryProfile}`,
          `--profile-directory=${this.profile}`,
          "--disable-extensions",
          "--disable-component-extensions-with-background-pages",
          "--no-first-run",
          "--no-default-browser-check",
          "--new-window",
          "https://claude.ai/",
        ],
        { stdio: "ignore", windowsHide: true },
      );
      const page = await waitForClaudeTarget(port, timeoutMs);
      client = new CdpClient(page.webSocketDebuggerUrl);
      await client.open(timeoutMs);
      const [cookieReply, userAgentReply] = await Promise.all([
        client.call(
          "Network.getCookies",
          { urls: ["https://claude.ai/"] },
          timeoutMs,
        ),
        client.call(
          "Runtime.evaluate",
          { expression: "navigator.userAgent", returnByValue: true },
          timeoutMs,
        ),
      ]);
      return createClaudeSession({
        cookies: cookieReply.cookies ?? [],
        userAgent: userAgentReply.result?.value ?? "",
        timeoutMs,
        provider: { ...this.describe(), state: "authenticated" },
        cleanup: async () => {
          client.close();
          await stopChild(child);
          await removeTemporaryProfile(temporaryProfile);
        },
      });
    } catch (error) {
      client?.close();
      await stopChild(child);
      await removeTemporaryProfile(temporaryProfile);
      throw error;
    }
  }
}

export const chromiumBrowserDefinitions = browserDefinitions;
