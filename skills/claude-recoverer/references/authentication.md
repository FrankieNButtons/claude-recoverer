# Authentication providers

Use authentication only for online membership queries, current Project context, and original output-file downloads. Finished-package validation and import are local-only.

## Consent wording

Before discovery, ask:

> Is there a local browser session that can still access claude.ai? The recovery tool can try a temporary copy of a supported browser profile without showing Cookie values. If automatic browser access is unavailable, you may provide the path to a local Cookie jar that you created; the Agent will not open or display its contents.

Do not run discovery until the user permits it. Discovery is not authorization to access a Profile.

## Privacy contract

Never ask for or accept Cookie plaintext, request headers, passwords, API keys, or session tokens through chat, CLI arguments, environment variables, plans, reports, or package manifests. The Agent must not open, read, summarize, or display a user-provided Cookie file. Pass only its absolute path to the CLI.

Signed query parameters, authentication headers, and Cookie values must never appear in errors, JSON output, logs, audit events, packages, or backups.

## Discover and select

1. Run the read-only discovery command:

   ```bash
   node "$CLI" auth discover --json
   ```

2. Present only the Provider name, Profile name, and availability state. Retain the CLI's opaque Provider ID only to map the user's later selection to a command. A provider in `available` state is not yet proven authenticated.
3. Ask the user to select one exact Provider before authorization. Do not select a convenient default.
4. Verify the selected provider:

   ```bash
   node "$CLI" auth verify --provider PROVIDER-ID --json
   ```

Provider states are `available`, `needsAuthorization`, `authenticated`, `unauthenticated`, `experimental`, and `unsupported`.

## Preserve the selected provider

After selection, every online workflow command must carry the same Provider explicitly:

```bash
node "$CLI" account inventory --auth-provider PROVIDER-ID ...
node "$CLI" account prepare --auth-provider PROVIDER-ID ...
node "$CLI" project context-capture --auth-provider PROVIDER-ID ...
node "$CLI" output --auth-provider PROVIDER-ID ...
```

For `cookie-file`, add `--cookie-file /absolute/path/to/cookies.txt`. For `remote-cdp`, add `--cdp-endpoint http://127.0.0.1:PORT`. These are Provider configuration paths or endpoints, not credential plaintext. Do not pass Cookie plaintext through arguments or environment variables.

If the selected Provider becomes unavailable or unauthenticated, stop and report the non-secret state. Re-run discovery or switch Providers only after new user authorization.

## Provider choices

- Chromium profile: implemented families are Chrome, Edge, Brave, and Chromium. Treat a concrete browser/profile as supported only after discovery and minimal authenticated verification succeed. The CLI copies only minimum profile state to a temporary directory, starts the exact temporary browser process, obtains claude.ai state through CDP, and deletes the copy after verified process shutdown.
- Remote CDP: connect only to a local endpoint explicitly selected by the user. The target must contain an open `https://claude.ai/` page. Cookie responses remain in memory and are never persisted.
- Cookie file: accept an absolute path to a user-created Netscape Cookie jar or scoped JSON file. Reject unrelated domains. Recommend user-only permissions. Never copy the file into the Skill, package, log, report, or backup. Delete it only when the user explicitly supplies `--delete-cookie-file-after-use`.

Do not infer Firefox, Safari, or another browser as supported from profile-path discovery alone.
