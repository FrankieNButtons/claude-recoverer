# Claude Cowork portable backup v1

This is the local-to-local companion to the web/account-export rescue workflow. It does not replace or modify the authenticated download and account recovery tools.

## Two independent recovery paths

1. `web`: rescues an account export, authenticates Project membership, downloads still-available output binaries, creates a normalized recovery package, and imports it into Cowork.
2. `cowork`: exports already-local Cowork Projects and standalone sessions, including their raw JSONL transcripts, uploads, outputs, and selected Project-folder files, then imports them on the same or another supported device.

The unified dispatcher is:

```bash
node claude-recovery.mjs web --help
node claude-recovery.mjs cowork --help
```

## Export

Inventory first:

```bash
node cowork-portable-v1.mjs inventory
```

Export everything directly to ZIP:

```bash
node cowork-portable-v1.mjs export \
  --zip-out /path/to/cowork-backup.zip \
  --projects all \
  --conversations all \
  --project-files safe
```

Select Projects and standalone sessions using comma-separated exact names, source IDs, or session IDs:

```bash
node cowork-portable-v1.mjs export \
  --zip-out /path/to/selected.zip \
  --projects "Project A,Project B" \
  --conversations "Conversation title" \
  --project-files safe
```

Project-file modes:

- `safe` is recommended. It excludes source-control internals, dependency directories, `.env` files, credential-like files, private keys, symlinks, and individual files over 50 MiB.
- `all` copies every regular file and still excludes symlinks.
- `none` preserves the Project/session tree without copying Project working-folder files.

Session uploads and outputs are not governed by `--project-files`; they are always included except transient office-lock and temporary files.

## Validate and inspect

```bash
node cowork-portable-v1.mjs validate --package /path/to/package-or.zip
node cowork-portable-v1.mjs list --package /path/to/package-or.zip
```

Every copied transcript, upload, output, and Project file is covered by a SHA-256 entry. Transcript JSONL is parsed during validation.

## Import

Quit Claude Desktop before writing its local Cowork state, then run:

```bash
node cowork-portable-v1.mjs import \
  --package /path/to/cowork-backup.zip \
  --projects all \
  --conversations all \
  --project-root "/path/for/restored/projects"
```

Import behavior:

- Without `--project-root`, Project working files use the most common parent
  directory inferred from existing native Spaces and fall back to `~/repos`.
- `--project-root /absolute/path` overrides the destination.

- On the source device, matching source session and space IDs are treated as already present.
- On another device, deterministic new Cowork space, session, and CLI transcript IDs are generated from the package ID and source IDs.
- Absolute session, output, upload, and Project-folder paths inside JSONL are recursively rewritten for the target device.
- The target device's existing Cowork template supplies `.claude.json`; account state, OAuth data, Cookie databases, and audit keys are never included.
- Repeat imports are idempotent through package/source provenance fields.

## Package contents

```text
cowork-package/
  manifest.json
  IMPORT.md
  reports/inventory.json
  sessions/<source-session-id>/
    session.json
    transcripts/primary.jsonl
    assets/uploads/...
    assets/outputs/...
  project-files/<source-space-id>/<folder-index>/...
  project-state/<source-space-id>/memory/...
```

Raw Cowork transcript records are preserved. Each Project entry also retains its native Space metadata, including Description and Instructions, plus internal Memory/state files. The importer changes only identifiers and machine-specific absolute paths required by the target Cowork installation.
