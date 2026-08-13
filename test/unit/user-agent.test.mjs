import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chromiumUserAgent,
  discoverUserAgents,
  resolveUserAgent,
} from "../../src/auth/user-agent.mjs";

const platform = (name) => ({
  platform: name,
  home: "/synthetic-home",
  localAppData: "C:\\Synthetic\\Local",
  programFiles: "C:\\Synthetic\\Program Files",
  programFilesX86: "C:\\Synthetic\\Program Files (x86)",
});

test("User-Agent discovery supports synthetic macOS, Windows, and Linux adapters", async () => {
  const mac = await discoverUserAgents({
    platform: platform("darwin"),
    adapters: { readMacVersion: async () => "130.1.2.3" },
  });
  assert.equal(mac.length, 4);
  assert.match(mac[0].value, /Chrome\/130\.1\.2\.3/);

  const windows = await discoverUserAgents({
    platform: platform("win32"),
    adapters: { readWindowsVersion: async () => "131.2.3.4" },
  });
  assert.equal(windows.length, 4);
  assert.match(windows[1].value, /Edg\/131\.2\.3\.4/);

  const linux = await discoverUserAgents({
    platform: platform("linux"),
    adapters: {
      findExecutable: async (commands) => `/synthetic/${commands[0]}`,
      spawnSync: () => ({ status: 0, stdout: "Browser 132.3.4.5", stderr: "" }),
    },
  });
  assert.equal(linux.length, 4);
  assert.match(linux[0].value, /X11; Linux x86_64/);
});

test("User-Agent resolution follows custom, selected, credential, auto, fallback priority", async () => {
  const candidate = {
    id: "chrome:130", browser: "chrome", name: "Chrome", version: "130.0.0.0",
    value: chromiumUserAgent("130.0.0.0", "linux"), source: "synthetic", platform: "linux",
  };
  assert.equal((await resolveUserAgent({ userAgent: "Custom/1", candidates: [candidate] })).source, "custom");
  assert.equal((await resolveUserAgent({ userAgentBrowser: "chrome", candidates: [candidate] })).source, "selected-browser");
  assert.equal((await resolveUserAgent({ credentialUserAgent: { value: "Credential/1", source: "auto" }, candidates: [] })).value, "Credential/1");
  assert.equal((await resolveUserAgent({ candidates: [candidate] })).source, "auto");
  const fallback = await resolveUserAgent({ candidates: [], platform: platform("win32") });
  assert.equal(fallback.source, "fallback");
  assert.match(fallback.value, /^Mozilla\/5\.0/);
});
