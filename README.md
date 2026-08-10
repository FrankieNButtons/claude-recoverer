![ClaudeRecoverer banner](docs/assets/claude-recoverer-banner.svg)

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <strong>Rescue Claude account data, build portable recovery packages, and migrate Claude Desktop Cowork Projects and conversations.</strong>
</p>

<p align="center">
  <img alt="Version 0.2.1" src="https://img.shields.io/badge/version-0.2.1-6366f1">
  <img alt="Node.js 20 or newer" src="https://img.shields.io/badge/Node.js-%E2%89%A520-22c55e">
  <img alt="CLI and Agent Skill" src="https://img.shields.io/badge/interface-CLI%20%2B%20Agent%20Skill-06b6d4">
  <img alt="Experimental" src="https://img.shields.io/badge/status-experimental-f59e0b">
  <img alt="Tested on macOS" src="https://img.shields.io/badge/tested-macOS-64748b">
</p>

ClaudeRecoverer is a cross-platform Node.js CLI and self-contained Agent Skill for recovering data from official Claude account exports, supplementing it with files that remain accessible through an authorized local browser session, and importing the resulting pure-data package into Claude Desktop Cowork.

It also provides a separate Cowork portability workflow for backing up and migrating local Projects and standalone conversations without relying on a Claude account or cloud sync.

The current public distribution target is the self-contained Agent Skill. The CLI remains an advanced, source-checkout interface and is intentionally not published to npm yet.

> [!IMPORTANT]
> ClaudeRecoverer is experimental and unofficial. It is not affiliated with Anthropic. Use it only with accounts, exports, browser sessions, and local Cowork data that you own or are authorized to recover. Always validate a package and back up the destination before importing it.

## Why this project exists

A disabled Claude organization may prevent new or continued conversations while parts of the account remain readable. Official exports preserve much of the conversation structure, and an existing authenticated browser session may still provide Project membership metadata or original generated files. ClaudeRecoverer turns those sources into a validated, portable recovery package instead of leaving the recovery process as a collection of one-off scripts.

The best currently known recovery condition is:

1. an official full-account export is available; and
2. a signed-in browser can still open Claude account pages, view conversations or Projects, and download files, even though prompts fail with `Your Organization has been disabled`.

An export alone is still a valuable preserved source. Version 0.2.1 can
archive it offline only after explicit acceptance of incomplete Project
membership and online files. Account rescue otherwise pursues the best available
result and requires browser availability, Provider discovery permission, and
Provider selection to be resolved before choosing offline mode. Login-only rescue
is limited to known resources with sufficient identifiers and paths.

## What it can recover

| Workflow | Source | Result |
| --- | --- | --- |
| Account rescue | Official Claude export plus optional authenticated access | Portable account recovery package |
| Complete Project recovery | Exported Project metadata, conversations, documents, and accessible knowledge files | Cowork Project with Description, Instructions, Memory, files, and related conversations |
| Output recovery | Conversation ID and output path, filename, or exported file UUID | Original binary when the Claude endpoint remains accessible |
| Cowork backup | Local Claude Desktop Cowork state and linked Project folders | Selectable, portable Cowork package |
| Cowork import | Account or Cowork recovery package | Projects and standalone conversations restored into local Cowork |

Recovery packages can contain:

- Project and conversation relationships;
- prompts, responses, exported execution records, uploads, and outputs;
- Project Description, Instructions, Memory, documents, and knowledge files;
- Cowork transcripts, native Space metadata, and selected linked Project files;
- hashes, completeness state, idempotence metadata, and rollback information.

If an original output has expired and returns `404`, the package records it as
unavailable. The schema and validator can represent an externally produced
`reconstructed` asset with explicit provenance, but this release has no supported
automatic reconstruction command and never executes exported JS, Python, or shell
generation traces. Reconstructed content is never reported as the original binary.

## Recovery model

```mermaid
flowchart LR
    A["Official Claude export"] --> C["Account recovery package"]
    B["Explicitly selected AuthProvider"] -. "optional enrichment" .-> C
    D["Local Cowork state"] --> E["Cowork portable package"]
    C --> V["Validate and inspect"]
    E --> V
    V --> I["Selective Cowork import"]
    I --> Q["Verify and test idempotence"]
```

Package construction and Cowork import are intentionally separate actions. A package is pure data: it does not contain Cookies, browser databases, OAuth state, account configuration, or executable recovery tools.

## Known limitations

- Claude may return HTTP `404` for deleted historical outputs. The resulting
  package can remain structurally valid while incomplete, and one failed
  download task may correspond to multiple missing resource references.
- Shared-path references cannot all be proven to represent independent
  historical binary versions.
- This release has no supported automatic reconstruction command.
- Cowork transcript recovery is linear and does not guarantee the original
  conversation branch topology.
- `ok: true` means structurally valid; it does not mean `complete: true`.

## Requirements

- Node.js 20 or newer;
- an official Claude account export for account rescue;
- Claude Desktop Cowork only when backing up or importing local Cowork data;
- optional authorized browser/Profile, local CDP endpoint, or user-created Cookie file for online enrichment.

The guided rescue workflow benefits from an Agent with Computer Use when browser or desktop interaction is required. The deterministic CLI itself remains usable directly from a terminal.

## Quick start

From a source checkout:

```bash
npm link
claude-recoverer --help
claude-recoverer doctor --workflow all
claude-recoverer self-test --mode sandbox --json
```

Discover authentication providers without exposing Cookie values:

```bash
claude-recoverer auth discover --json
claude-recoverer auth verify --provider <provider-id> --json
```

The user must explicitly select a discovered provider. If automatic browser access is unavailable, pass only the absolute path of a user-created Cookie jar or restricted Cookie JSON file to the `cookie-file` provider. Do not paste Cookie values into chat, arguments, environment variables, reports, or package manifests.

### Build an account recovery package

Start with read-only checks, then build and validate the package:

```bash
claude-recoverer doctor \
  --workflow account \
  --export-dir /absolute/path/to/claude-export

claude-recoverer account prepare \
  --auth-provider <provider-id> \
  --export-dir /absolute/path/to/claude-export \
  --export-zip /absolute/path/to/data-organization-export.zip \
  --bundle-dir /absolute/path/to/recovery-package

claude-recoverer account validate \
  --package /absolute/path/to/recovery-package

claude-recoverer account pack \
  --bundle-dir /absolute/path/to/recovery-package \
  --zip-out /absolute/path/to/claude-recovery.zip
```

Use `claude-recoverer account --help` for Project/conversation selection, missing-output policy, concurrency, and provider-specific options.

### Back up local Cowork

This workflow does not require a Claude account, browser, organization ID, or Cookies:

```bash
claude-recoverer cowork inventory

claude-recoverer cowork export \
  --zip-out /absolute/path/to/cowork-backup.zip \
  --projects all \
  --conversations all \
  --project-files safe

claude-recoverer cowork validate \
  --package /absolute/path/to/cowork-backup.zip
```

`--project-files safe` excludes common dependency folders, source-control internals, environment files, credential-like files, private keys, symlinks, and files larger than 50 MiB.

### Import into Cowork

Quit Claude Desktop first, preserve a recoverable backup, validate the package, and treat import as a separate authorization:

```bash
claude-recoverer account import \
  --package /absolute/path/to/claude-recovery.zip \
  --projects all \
  --conversations confirmed-standalone \
  --project-root /absolute/path/to/project-folders
```

The importer can infer the common linked-folder parent used by existing native Cowork Spaces, while `--project-root` lets the user choose another destination. Import workflows preserve conflict backups and support repeat-import idempotence checks.

## Agent Skill

The self-contained Skill lives at [`skills/claude-recoverer/`](skills/claude-recoverer/). Its `SKILL.md` performs a fixed initial intake, routes each request to one focused workflow, and uses the bundled hashed runtime instead of silently depending on a repository or global CLI installation.

Build and verify the distributable Skill:

```bash
npm run build:skill
npm run verify:skill
npm run release:skill
```

`release:skill` produces `dist/claude-recoverer-skill-v0.2.1.zip` and a
matching `.sha256` file. It rebuilds the hashed runtime, rejects local metadata,
extracts the finished archive into an isolated temporary directory, and runs the
Skill self-test before reporting success.

The initial account-rescue intake asks for:

1. the local path to an official full-account export;
2. whether a signed-in browser can still view account content or download files;
3. permission to discover local authentication providers and the user's explicit selection;
4. alternatively, only the path to a user-created Cookie file, never Cookie plaintext;
5. package destination and selection, followed by separate authorization for any Cowork import.

## Privacy and safety

- Authentication is scoped to `claude.ai` and performed through an explicitly selected `AuthProvider`.
- Cookie plaintext remains inside the authentication layer and is not accepted in chat, CLI arguments, environment variables, workflow plans, logs, reports, or recovery packages.
- Signed URLs and authentication headers are redacted from diagnostics.
- Real exports, recovery packages, Cowork state, and user documents must never be committed as fixtures.
- Only synthetic data under `testdata/sanitized/` is intended for source control.
- Local Cowork backup/import does not require account binding or cloud synchronization.
- Import is preceded by validation and a recoverable destination backup; `--force` should be used only for an exact, user-approved target.

## Platform and integration status

| Area | Status |
| --- | --- |
| macOS discovery and Cowork workflows | Implemented and tested |
| Windows adapters | Implemented; real-device validation pending |
| Linux adapters | Implemented; real-device validation pending |
| Official Claude export to recovery package | Implemented |
| Claude Desktop Cowork backup/import | Implemented |
| Gateway-mode Claude Cowork | Supported as a target data format, not recommended as the rescue Agent |
| Other Cowork platforms, including OpenWork | Not implemented |
| Cross-software structured import | Not implemented |

## TODO — Help Wanted

The following gaps need real-world testing or community adapters:

- [ ] **Test fully UI-blocked accounts.** The rescue account used during development can still enter Claude's conversation-management interface; only creating a new conversation or continuing an existing one returns `Your Organization has been disabled`. We have not tested accounts that cannot enter the interface and only show a managed-account notice. Community testing is needed to determine whether known output-file URLs remain downloadable with an authorized session in that state.
- [ ] **Validate Windows and Linux end to end.** Cross-platform adapters exist, but the complete workflow has currently been tested only on macOS. Windows validation is next; Linux and additional filesystem/browser combinations still need coverage.
- [ ] **Support other Cowork implementations.** Backup and import currently target Claude Desktop Cowork, not OpenWork or other Cowork-compatible platforms.
- [ ] **Build cross-software import adapters.** Contributors are invited to map the recovery package's structured Projects, conversations, uploads, outputs, and execution records into other Cowork platforms.
- [ ] **Reduce reliance on Computer Use.** Browser and desktop orchestration currently benefits substantially from Computer Use. Do not use Gateway-mode Claude Cowork itself as the rescue Agent unless it has a separately configured third-party Computer Use MCP; its native environment does not provide one.

When contributing a platform adapter, keep the recovery ZIP a pure-data format, preserve source-versus-reconstructed file provenance, and never introduce credential material into packages or logs.

## Development and verification

```bash
npm run check
npm test
npm run build:skill
npm run verify:skill
npm run release:skill
npm pack --dry-run
```

The offline suite covers authentication boundaries, signed-URL sanitization, pure Node ZIP handling, cross-platform path candidates, isolated Skill reachability, output recovery, Cowork round trips, complete Project-context capture and application, repeat-import idempotence, conflict rollback, cleanup, and public-tree privacy checks.

Repository layout:

```text
bin/                         Standalone CLI entry point
src/                         Shared modular core
libexec/                     Recovery and migration workflows
scripts/                     Build, verification, and release tooling
skills/claude-recoverer/     Self-contained Agent Skill and runtime
test/                        Unit and integration tests
testdata/sanitized/          Synthetic fixtures safe for source control
```

## Contributing

Issues, reproducible test reports, sanitized fixtures, platform validation, and import adapters are welcome. Never attach real account exports, Cookies, recovery packages, Cowork databases, private documents, or unredacted signed URLs to a public issue.

Please include the operating system, Node.js version, workflow, redacted command shape, package schema/version, and exact error code in a report. Clearly distinguish original downloaded binaries from reconstructed files.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution checklist,
[SECURITY.md](SECURITY.md) for private vulnerability reporting, and
[CHANGELOG.md](CHANGELOG.md) for release history.

## License

ClaudeRecoverer is released under the [MIT License](LICENSE).

---

ClaudeRecoverer is a recovery and portability project, not an authentication bypass. It can preserve and migrate only data that exists in an official export, local Cowork state, or endpoints still accessible through the user's authorized session.
