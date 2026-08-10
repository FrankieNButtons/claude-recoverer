# Cowork import

Use this workflow only after a package validates. Account-recovery packages and local Cowork packages use different import subcommands.

## Prerequisites

- Quit Claude Desktop before writing local Cowork state.
- Start Cowork at least once on a new device so a valid target template session exists.
- Resolve the exact Cowork root and target Project root.
- Preserve a recoverable backup of current Cowork state.
- Obtain explicit authorization for the import target and selection.

Do not request browser access or Cookies. Importing a finished package is local-only.

Cowork stores Space metadata, sessions, and native Memory in its application
support tree, but `folders[].path` points to a normal user-selected working
directory. If `--project-root` is omitted, the importer infers the most common
parent directory used by existing native Cowork Spaces and falls back to
`~/repos`. Pass `--project-root /absolute/path` to override it.

## Back up current Cowork state

Prefer a validated portable snapshot before importing:

```bash
node "$CLI" cowork export \
  --zip-out /absolute/pre-import-backup.zip \
  --projects all \
  --conversations all \
  --project-files none
node "$CLI" cowork validate --package /absolute/pre-import-backup.zip
```

Keep the backup outside the Cowork root.

## Import a local Cowork package

```bash
node "$CLI" cowork validate --package /absolute/cowork-package.zip
node "$CLI" cowork list --package /absolute/cowork-package.zip
node "$CLI" cowork import \
  --package /absolute/cowork-package.zip \
  --projects all \
  --conversations all \
  --project-root /absolute/restored-projects
```

## Import an account-recovery package

Use confirmed active history by default:

```bash
node "$CLI" account validate --package /absolute/account-package.zip
node "$CLI" account list --package /absolute/account-package.zip
node "$CLI" account import \
  --package /absolute/account-package.zip \
  --projects all \
  --conversations confirmed-standalone \
  --project-root /absolute/restored-projects \
  --import-backup-dir /absolute/pre-import-state
```

For packages with `capabilities.projectContext: embedded-v1`, the same command
restores both conversations and Project-native context entirely from the package.
It does not access the browser or network. Incomplete embedded Project context is
rejected unless the user explicitly accepts export-only context with
`--allow-incomplete-project-context`.

Use exact names or UUIDs for selective import. Do not include `export-only` unless the user explicitly requests it and accepts unavailable outputs.

## Verification

1. Run `cowork inventory` against the target.
2. Compare expected and imported Project/session counts.
3. Confirm reported assets and Project files exist and match package hashes.
4. Confirm Description, Instructions, Memory, and embedded knowledge files match.
5. Re-run the same import when an idempotence test is safe. Expect zero new sessions and the prior Project context reported as existing.
6. Launch Claude Desktop only after filesystem verification completes.

If an import fails, preserve the package and backup. Do not attempt manual JSONL repair until following the troubleshooting reference.
