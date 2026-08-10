# Complete Project recovery

Use this workflow to produce one portable account recovery package that completely represents each selected Project, then import it into Claude Desktop Cowork without the original export, browser, account, or network.

## Definition of complete

Each recoverable Project contains:

- Project UUID, exact name, Description, Instructions, and Memory;
- Project-associated conversations with prompts, responses, uploads, outputs, thinking summaries, and tool traces represented by the export;
- exported text documents;
- authenticated binary Project knowledge files;
- hashes, provenance, completeness state, and Cowork mappings.

The account manifest links each Project to its embedded context through `contextPath` and records `contextComplete`. The package-level `projectContextsComplete` must be true before calling the Project rescue complete.

## Build the complete package

1. Run the account preflight from [account-rescue.md](account-rescue.md).
2. Prepare an account package selecting the exact Projects:

   ```bash
   node "$CLI" account prepare \
     --auth-provider PROVIDER-ID \
     --organization-id UUID \
     --export-dir /absolute/export \
     --bundle-dir /absolute/account-package \
     --projects UUID-or-exact-name,... \
     --conversations none
   ```

   Preparation uses one explicitly selected AuthProvider. It embeds each Project's native context at `projects/PROJECT-UUID/context/`; Cookie values and signed asset query strings are not stored.

3. Validate and inspect the unpacked package:

   ```bash
   node "$CLI" account validate --package /absolute/account-package
   node "$CLI" account list --package /absolute/account-package
   ```

   Require all of the following for a complete selected Project: `outputDownloadsComplete`, `contextIncluded`, `contextComplete`, and package `projectContextsComplete`.

4. Pack and independently validate the ZIP:

   ```bash
   node "$CLI" account pack \
     --bundle-dir /absolute/account-package \
     --zip-out /absolute/account-package.zip
   node "$CLI" account validate --package /absolute/account-package.zip
   ```

The ZIP is the complete migration artifact. Keep the unpacked directory only as a working copy.

`--project-root` controls the working-file destination during import. If it is
omitted, the CLI infers the most common parent directory of existing native
Cowork Spaces and falls back to `~/repos`; it does not default to
`~/repos/Claude Projects`.

## Import from the package

Quit Claude Desktop and make a validated Cowork backup. Import is local-only:

```bash
node "$CLI" account import \
  --package /absolute/account-package.zip \
  --projects UUID-or-exact-name,... \
  --conversations none \
  --cowork-root /absolute/cowork-root \
  --project-root /absolute/restored-projects \
  --import-backup-dir /absolute/import-backup
```

The importer performs two verified stages from the same package:

1. create or match the Cowork Space and restore associated conversations;
2. apply Description, Instructions, native Memory, exported documents, and binary knowledge files.

The second stage resolves exactly one Space by exact Project name, validates hashes before writing, backs up `spaces.json`, existing Memory, and conflicting files, then verifies package-to-Cowork equality. A repeated import reports existing Projects and existing Project context rather than duplicating them.

Incomplete embedded Project context is rejected by default. Use `--allow-incomplete-project-context` only when the user explicitly accepts an export-only restoration and the missing binary knowledge files are reported.

## Verify before launching Claude

1. Confirm import result `ok: true` and no failures.
2. Preserve the reported `importBackupDir`.
3. Run Cowork inventory and compare Project/session/file counts.
4. Confirm Project Description, Instructions, native Memory, knowledge filenames, and representative upload/output buttons.
5. Launch Claude Desktop only after filesystem verification succeeds.

## Advanced repair commands

Use the standalone `project context-*` commands only to inspect, rebuild, plan, reapply, or verify Project context independently of a full account package:

```bash
node "$CLI" project context-capture --auth-provider PROVIDER-ID --help
node "$CLI" project context-validate --package /absolute/context
node "$CLI" project context-plan --package /absolute/context --spaces-json /absolute/spaces.json
node "$CLI" project context-apply --package /absolute/context --spaces-json /absolute/spaces.json --backup-dir /absolute/new-backup
node "$CLI" project context-verify --package /absolute/context --spaces-json /absolute/spaces.json
```

Do not make a detached context package the normal complete-recovery deliverable.

## Safety and provenance

- Package construction may use browser authentication; package import never does.
- Never request, print, persist, or report Cookie plaintext or signed asset query strings.
- Never guess a file URL from UUID or filename; use only an exact authenticated API asset path.
- Never merge Projects by approximate name. Missing or duplicate exact matches are hard failures.
- Treat recovery packages as private artifacts and never commit them as test data.
- Preserve backups until UI verification succeeds; do not hand-edit Cowork JSONL or `spaces.json` after a failed import.
