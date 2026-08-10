# Security Policy

ClaudeRecoverer handles private account exports, authenticated browser state,
recovery packages, and local Cowork data. Treat every vulnerability that may
expose credentials or recovered content as security-sensitive.

## Supported versions

The project is experimental. Security fixes are provided for the latest tagged
release only.

## Report a vulnerability

Use a private GitHub Security Advisory for credential exposure, authentication
boundary failures, unsafe archive extraction, path traversal, unauthorized
Cowork mutation, or leakage of private recovery data:

<https://github.com/FrankieNButtons/claude-recoverer/security/advisories/new>

Do not open a public issue containing Cookies, authentication headers, signed
URLs, account exports, recovery packages, Cowork databases, private documents,
or real account identifiers. Non-sensitive bugs may use the public issue tracker.

## Credential boundary

ClaudeRecoverer never needs passwords, API keys, or Cookie plaintext through
chat or command-line arguments. Authentication must remain inside an explicitly
selected local AuthProvider. Recovery packages and diagnostic reports must not
contain Cookie databases, OAuth state, authorization headers, or signed query
parameters.
