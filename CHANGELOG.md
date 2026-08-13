# Changelog

All notable changes to ClaudeRecoverer are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.2] - 2026-08-13

### Added

- Direct, safely bounded official-export ZIP input for doctor and account
  inventory/prepare, with private temporary extraction and unique-root checks.
- Local loopback Cookie input with short-lived credential files and verified
  User-Agent selection.
- Cross-platform Chromium-family User-Agent discovery without reading profiles.
- Unique `--destination-parent` package allocation and stable Cowork diagnostics.

### Security

- Unified bounded Cookie parsing rejects unrelated domains, duplicate identities,
  control characters, Set-Cookie, and complete HTTP requests.
- ZIP extraction rejects traversal, absolute paths, links, encryption, duplicates,
  header mismatches, truncation, and configured entry/size/ratio limits while
  enforcing output limits during streaming decompression.
- Existing package and Skill ZIP destinations are not overwritten by default.

## [0.2.1] - 2026-08-10

### Added

- Bounded, diagnosable ClaudeSession GET/HEAD retries with shared per-session
  readiness checks, connection interruption handling, and response-body socket
  error handling. HTTP 403/404 responses, POST requests, and unknown failures
  are not retried.
- Automatic Organization resolution and multi-Organization Project matching.
- Settled Project-membership workers with independent concurrency, strict,
  best-effort, and fully offline policies.
- Incremental schema-version-1 membership evidence, unclassified conversation,
  and package completeness fields.
- Staged account preparation with validation before atomic destination commit.
- Shared Project, standalone, and unclassified output validation with separate
  structural, original-output, recovery-output, active, and Project-context
  completeness results.
- Strict package requirements for complete data, original outputs, and Project
  context while default packing remains available for valid incomplete bundles.
- Explicitly acknowledged offline preparation that performs no online download
  work and records unavailable online assets as blocked.
- Output provenance that distinguishes exact resource identity from shared-path,
  identity-ambiguous references while retaining one physical binary per fetch.
- Separate reporting for resource references, download tasks, shared-path groups,
  ambiguous references, and legacy references.
- A self-contained, hashed Skill runtime and isolated release verification.

### Fixed

- Response-body socket failures now participate in transport retry handling.
- Partial Project failures no longer cancel unrelated membership checks, and
  unknown membership is no longer classified or imported as standalone.
- Missing or unavailable outputs and incomplete Project context no longer make
  a structurally valid package fail validation or default packing.
- Cowork import no longer recreates generated text files from exported
  `create_file` tool calls; it copies only validated packaged assets.
- Account rescue does not select offline mode while browser availability or
  Provider choice is unresolved.
- Original export ZIP evidence survives extraction-directory renaming for
  Organization resolution.
- Shared output paths are fetched once while preserving every resource reference
  and its provenance.

### Validation

- Authenticated forward testing confirmed Organization matching, multi-Project
  recovery, complete Project-context capture, structurally valid incomplete
  package creation, and no Cowork mutation. Account-specific identifiers,
  names, content, and statistics are intentionally excluded from this record.

### Compatibility

- Account, Project, conversation, and ZIP package schema versions remain `1`.
- Existing assets without provenance remain readable. Identity-ambiguous
  shared-path references can satisfy recovery completeness but not independent
  original-output identity.
- Stable validate, list, pack, and import fields remain supported.

### Known limitations

- Claude may return HTTP 404 for deleted historical outputs. Such results remain
  structurally valid but incomplete, and one failed download task may correspond
  to multiple missing resource references.
- Shared-path references cannot all be proven to represent independent historical
  binary versions.
- The validator can represent externally produced reconstructed assets, but this
  release has no supported automatic reconstruction command and never executes
  exported generation scripts.
- Cowork transcript compilation remains linear and does not guarantee original
  conversation branch-topology fidelity.
- `ok: true` means the package is structurally valid; it does not imply
  `complete: true`.
- Package packing intentionally refuses to overwrite an existing ZIP by default.

## [0.2.0] - 2026-08-10

### Added

- Self-contained ClaudeRecoverer Agent Skill with a hashed bundled runtime.
- Official Claude account-export rescue package construction and validation.
- AuthProvider discovery for supported Chromium Profiles, explicit local CDP,
  and user-created Cookie files without exposing Cookie plaintext.
- Complete Project recovery with conversations, Description, Instructions,
  Memory, exported documents, accessible knowledge files, uploads, and outputs.
- Portable Claude Desktop Cowork backup, selective import, idempotence, conflict
  backup, rollback, and post-import verification.
- Pure Node ZIP creation and extraction with integrity and path-safety checks.
- Isolated sandbox self-test covering Cowork round trips, cleanup, authentication
  boundaries, and cross-platform path discovery.
- English and Simplified Chinese project documentation.

### Security

- Recovery packages are pure data and exclude browser profiles, Cookies, OAuth
  state, account configuration, and executable recovery tools.
- Online requests are restricted to `claude.ai`; signed URLs and authentication
  headers are sanitized from diagnostics.

### Known limitations

- The public release target is the Agent Skill; the advanced CLI is not
  published to npm.
- Complete real-device testing has been performed only on macOS.
- Accounts that cannot enter the Claude management interface remain untested.
- Export-only bulk preparation and login-only bulk rescue are not yet fully
  implemented despite their documented recovery classifications.
- Other Cowork platforms, including OpenWork, are not supported.

[Unreleased]: https://github.com/FrankieNButtons/claude-recoverer/compare/v0.2.2...HEAD
[0.2.2]: https://github.com/FrankieNButtons/claude-recoverer/releases/tag/v0.2.2
[0.2.1]: https://github.com/FrankieNButtons/claude-recoverer/releases/tag/v0.2.1
[0.2.0]: https://github.com/FrankieNButtons/claude-recoverer/releases/tag/v0.2.0
