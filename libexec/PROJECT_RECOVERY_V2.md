# Claude Project recovery v2

This compatibility workflow prepares one Claude web Project as a normalized bundle and applies it to Claude Desktop Cowork. Prefer the account recovery workflow when rescuing an entire account.

## Prepare

```bash
claude-recoverer project prepare \
  --auth-provider PROVIDER-ID \
  --organization-id ORGANIZATION-UUID \
  --project-id PROJECT-UUID \
  --export-dir /absolute/export-directory \
  --bundle-dir /absolute/project-bundle
```

Preparation uses one explicitly selected AuthProvider to query Project membership and download available original output binaries. The workflow receives only ClaudeSession request methods.

## Validate

```bash
claude-recoverer project validate \
  --bundle-dir /absolute/project-bundle
```

Validation checks the normalized records, output presence, and SHA-256 values.

## Apply

Quit Claude Desktop and preserve a Cowork backup before applying:

```bash
claude-recoverer project apply \
  --bundle-dir /absolute/project-bundle \
  --project-folder /absolute/project-folder
```

Apply creates deterministic Cowork Space, session, and transcript identifiers; restores upload labels and available outputs; and writes a mapping that keeps repeat execution idempotent.

Unavailable upload binaries are never fabricated. Missing original outputs block apply unless the surrounding recovery workflow explicitly handles and reports them.
