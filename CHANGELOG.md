# Changelog

All notable changes to ClaudeRecoverer are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/FrankieNButtons/claude-recoverer/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/FrankieNButtons/claude-recoverer/releases/tag/v0.2.0
