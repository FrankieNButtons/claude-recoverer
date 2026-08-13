# Authentication providers

Use authentication only for online membership queries, current Project context, and original output-file downloads. Finished-package validation and import are local-only.

## Consent boundary

An explicit request to build a complete account rescue package authorizes
read-only AuthProvider and User-Agent discovery after the supplied export passes
preflight. Run discovery without separately asking whether a browser exists or
whether capability listing is allowed. Discovery reports only safe Provider,
Profile, browser, version, and availability descriptors; it is not authorization
to access a Profile or account.

Present all discovered Profiles and local Cookie input in one selection. Require
the user to select one exact method before authorization. Recommend Cookie input;
Browser Profile authentication is currently verified on macOS only. Do not
choose offline merely because no Provider has been selected yet. Offline account
rescue is permitted only after available methods fail or the user explicitly
accepts an incomplete result.

## Privacy contract

Never ask for or accept Cookie plaintext, request headers, passwords, API keys, or session tokens through chat, CLI arguments, environment variables, plans, reports, or package manifests. The Agent must not open, read, summarize, or display a user-provided Cookie file. Pass only its absolute path to the CLI.

When the user has Cookie text but no safely prepared file, keep it out of chat
and shell history. Ask the user to enter it in the local page created by:

```bash
node "$CLI" auth cookie-input --json
```

The page binds only to `127.0.0.1`, verifies the credential against
`/api/organizations`, and emits a short-lived credential-file path. Use that
path with the `cookie-file` Provider. The default lifetime is 30 minutes; pass
`--delete-credential-after-use` when the user authorizes deletion after a
successful online request. `--delete-cookie-file-after-use` remains for a
user-created non-credential Cookie file. On Windows, the credential is stored
under the current user's LocalAppData or temporary directory and relies on the
current user's ACL; do not describe this as POSIX `0600`.

Run `cookie-input` as a long-lived blocking command. Preserve the execution
tool's live session ID and keep the same Agent turn active while the user uses
the page. Poll that exact session at least every 30 seconds until it returns the
credential-file JSON, then continue the already authorized rescue workflow
without asking the user to report submission. Do not launch a second input
server. If the process or listener exits, report that state and start a new page
only after the user agrees to retry; an open browser tab is not evidence that
the local service remains alive.

Signed query parameters, authentication headers, and Cookie values must never appear in errors, JSON output, logs, audit events, packages, or backups.

## Discover and select

1. Run the read-only discovery command:

   ```bash
   node "$CLI" auth discover --json
   ```

   User-Agent candidates can be inspected without reading Profiles:

   ```bash
   node "$CLI" auth user-agent discover --json
   ```

   UA priority is explicit `--user-agent`, explicit
   `--user-agent-browser`, the short-lived credential's UI selection, automatic
   installed Chromium candidate, then the built-in modern fallback. The
   Browser Profile Provider continues to use CDP `navigator.userAgent` and does
   not run this scan.

2. Present only the Provider name, Profile name, and availability state. Retain the CLI's opaque Provider ID only to map the user's later selection to a command. A provider in `available` state is not yet proven authenticated.
3. Ask the user to select one exact Provider before authorization. Do not select a convenient default.
4. Verify the selected provider:

   ```bash
   node "$CLI" auth verify --provider PROVIDER-ID --json
   ```

   When no Organization was supplied, verification queries `/api/organizations` and returns only validated Organization IDs and names. Preserve that result for Organization resolution instead of discarding it.

   A newly opened `ClaudeSession` performs its own bounded readiness check against
   `/api/organizations`. The check uses at most three attempts within about 15
   seconds. Concurrent readiness callers share one Promise and a successful result
   is cached only for that session. A later CLI process opens a new session and
   performs readiness again.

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

Metadata GET/HEAD requests use at most three total attempts, normally with a
30-second total budget, a 10-second per-attempt cap, and jittered backoff near
1.5 and 3 seconds. Only recognized connection resets, timeouts, Undici socket
errors, and prematurely closed sockets are retried. HTTP responses, POST requests,
and unknown transport errors are never retried.

When multiple Organizations are available, test exported Project UUIDs against each Organization. Treat HTTP 404 as a definite non-match. Treat network, permission, authentication, rate-limit, and other API failures as unavailable evidence, never as a non-match. If one Organization cannot be proven unique, return `ORGANIZATION_SELECTION_REQUIRED` with only safe Organization IDs, names, and match states.

## Provider choices

- Chromium profile: implemented families are Chrome, Edge, Brave, and Chromium. Treat a concrete browser/profile as supported only after discovery and minimal authenticated verification succeed. The CLI copies only minimum profile state to a temporary directory, starts the exact temporary browser process, obtains claude.ai state through CDP, and deletes the copy after verified process shutdown.
- Remote CDP: connect only to a local endpoint explicitly selected by the user. The target must contain an open `https://claude.ai/` page. Cookie responses remain in memory and are never persisted.
- Cookie file: accept an absolute path to a user-created Netscape Cookie jar,
  scoped JSON array or `{cookies:[...]}`, Cookies Editor header string, or
  DevTools `Cookie:` header file. Header values are scoped to `claude.ai`.
  Reject Set-Cookie, full HTTP requests, controls, duplicates, unrelated
  domains, empty input, and oversized input. Recommend user-only permissions.
  Never copy the file into the Skill, package, log, report, or backup. Delete a
  user-created file only with `--delete-cookie-file-after-use`; delete a valid
  short-lived credential only with `--delete-credential-after-use`.

On Windows, recommend `cookie-input` first. Browser Profile support is only a
candidate until discovery and authenticated verification succeed.

Do not infer Firefox, Safari, or another browser as supported from profile-path discovery alone.
