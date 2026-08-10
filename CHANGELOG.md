# Changelog

All notable changes to ClaudeRecoverer are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.1-beta.1] - 2026-08-10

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
- A self-contained Skill runtime containing 45 files.

### Fixed

- Response-body socket failures now participate in transport retry handling.
- Partial Project failures no longer cancel unrelated membership checks, and
  unknown membership is no longer classified or imported as standalone.
- Missing or unavailable outputs and incomplete Project context no longer make
  a structurally valid package fail validation or default packing.
- Cowork import no longer recreates generated text files from exported
  `create_file` tool calls; it copies only validated packaged assets.

### Validation

- Authenticated forward testing confirmed Organization matching, multi-Project
  recovery, complete Project-context capture, structurally valid incomplete
  package creation, and no Cowork mutation. Account-specific identifiers,
  names, content, and statistics are intentionally excluded from this record.

### Known limitations

- An Agent may choose offline mode too early when browser state has not been
  confirmed.
- Renaming an extracted export directory can prevent stable propagation of the
  original ZIP as Organization-resolution evidence.
- Offline preparation still walks every download task and can produce verbose
  logs.
- A conversation and remote path can map to multiple resource UUIDs; identity
  and provenance are not yet represented separately.
- The package schema accepts reconstructed assets, but no supported automatic
  reconstruction command is available yet.
- Import compiles messages linearly and does not guarantee branch-topology
  fidelity.
- Historical output HTTP 404 responses produce structurally valid but
  incomplete recovery packages.
- Package packing intentionally refuses to overwrite an existing ZIP by
  default; this is expected safety behavior.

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

[Unreleased]: https://github.com/FrankieNButtons/claude-recoverer/compare/v0.2.1-beta.1...HEAD
[0.2.1-beta.1]: https://github.com/FrankieNButtons/claude-recoverer/releases/tag/v0.2.1-beta.1
[0.2.0]: https://github.com/FrankieNButtons/claude-recoverer/releases/tag/v0.2.0
