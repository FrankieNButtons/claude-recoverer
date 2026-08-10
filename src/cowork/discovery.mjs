import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

export function coworkBaseCandidates(platform = process.platform) {
  const home = homedir();
  if (platform === "darwin") {
    return [
      join(
        home,
        "Library",
        "Application Support",
        "Claude-3p",
        "local-agent-mode-sessions",
      ),
    ];
  }
  if (platform === "linux") {
    const configHome = process.env.XDG_CONFIG_HOME ?? join(home, ".config");
    return [
      join(configHome, "Claude-3p", "local-agent-mode-sessions"),
      join(configHome, "claude-3p", "local-agent-mode-sessions"),
    ];
  }
  if (platform === "win32") {
    const appData = process.env.APPDATA ?? join(home, "AppData", "Roaming");
    const localAppData =
      process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");
    return [
      join(appData, "Claude-3p", "local-agent-mode-sessions"),
      join(localAppData, "Claude-3p", "local-agent-mode-sessions"),
    ];
  }
  return [];
}

export function discoverCoworkInstallations() {
  if (process.env.CLAUDE_COWORK_ROOT) {
    const path = resolve(process.env.CLAUDE_COWORK_ROOT);
    return existsSync(join(path, "spaces.json"))
      ? [{ path, source: "environment", modifiedAt: statSync(join(path, "spaces.json")).mtimeMs }]
      : [];
  }
  const candidates = [];
  for (const coworkBase of coworkBaseCandidates()) {
    if (!existsSync(coworkBase)) continue;
    if (existsSync(join(coworkBase, "spaces.json"))) {
      candidates.push({
        path: coworkBase,
        source: "platform-default",
        modifiedAt: statSync(join(coworkBase, "spaces.json")).mtimeMs,
      });
    }
    for (const entry of readdirSync(coworkBase, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = join(coworkBase, entry.name, "00000000");
      const spacesPath = join(candidate, "spaces.json");
      if (!existsSync(spacesPath)) continue;
      candidates.push({
        path: candidate,
        source: "platform-default",
        modifiedAt: statSync(spacesPath).mtimeMs,
      });
    }
  }
  candidates.sort(
    (left, right) =>
      right.modifiedAt - left.modifiedAt || left.path.localeCompare(right.path),
  );
  return candidates;
}

export function discoverCoworkRoot() {
  if (process.env.CLAUDE_COWORK_ROOT) {
    return resolve(process.env.CLAUDE_COWORK_ROOT);
  }
  const installations = discoverCoworkInstallations();
  return installations[0]?.path ?? coworkBaseCandidates()[0] ?? homedir();
}

function isNativeSpaceId(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    String(value ?? ""),
  );
}

export function discoverNativeProjectRoot(coworkRoot = discoverCoworkRoot()) {
  if (process.env.CLAUDE_COWORK_PROJECT_ROOT) {
    return resolve(process.env.CLAUDE_COWORK_PROJECT_ROOT);
  }
  const fallback = join(homedir(), "repos");
  const spacesPath = join(coworkRoot, "spaces.json");
  if (!existsSync(spacesPath)) return fallback;
  let spaces;
  try {
    const document = JSON.parse(readFileSync(spacesPath, "utf8"));
    spaces = Array.isArray(document.spaces) ? document.spaces : [];
  } catch {
    return fallback;
  }
  const groups = new Map();
  for (const space of spaces) {
    if (!isNativeSpaceId(space.id)) continue;
    const projectPath = space.folders?.[0]?.path;
    if (!projectPath || !isAbsolute(projectPath)) continue;
    const parent = dirname(resolve(projectPath));
    const current = groups.get(parent) ?? { count: 0, latestAt: 0 };
    current.count += 1;
    current.latestAt = Math.max(
      current.latestAt,
      Number(space.updatedAt ?? space.createdAt ?? 0),
    );
    groups.set(parent, current);
  }
  return (
    [...groups.entries()].sort(
      ([leftPath, left], [rightPath, right]) =>
        right.count - left.count ||
        right.latestAt - left.latestAt ||
        leftPath.localeCompare(rightPath),
    )[0]?.[0] ?? fallback
  );
}

export function discoverTemplateSessionId(coworkRoot) {
  if (process.env.CLAUDE_COWORK_TEMPLATE_SESSION_ID) {
    return process.env.CLAUDE_COWORK_TEMPLATE_SESSION_ID;
  }
  if (!existsSync(coworkRoot)) return null;
  const candidates = [];
  for (const name of readdirSync(coworkRoot)) {
    if (!/^local_.+\.json$/.test(name)) continue;
    const sessionId = basename(name, ".json");
    const claudeConfig = join(
      coworkRoot,
      sessionId,
      ".claude",
      ".claude.json",
    );
    if (!existsSync(claudeConfig)) continue;
    let activityAt = 0;
    try {
      const metadata = JSON.parse(
        readFileSync(join(coworkRoot, name), "utf8"),
      );
      activityAt = Number(metadata.lastActivityAt ?? metadata.createdAt ?? 0);
    } catch {
      activityAt = statSync(join(coworkRoot, name)).mtimeMs;
    }
    candidates.push({ sessionId, activityAt });
  }
  candidates.sort(
    (left, right) =>
      right.activityAt - left.activityAt ||
      left.sessionId.localeCompare(right.sessionId),
  );
  return candidates[0]?.sessionId ?? null;
}

export function requireTemplateSessionId(coworkRoot, configured) {
  const sessionId = configured ?? discoverTemplateSessionId(coworkRoot);
  if (!sessionId) {
    throw new Error(
      "No Cowork template session was found. Start Cowork once, create one local session, quit Claude Desktop, and retry or pass --template-session-id.",
    );
  }
  return sessionId;
}
