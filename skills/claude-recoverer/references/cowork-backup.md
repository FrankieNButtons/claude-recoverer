# Cowork backup and export

Use this workflow to export already-local Claude Desktop Cowork Projects and standalone conversations. It preserves Space metadata, Description, Instructions, native Memory/state files, transcripts, uploads, outputs, and selected working-folder files. It works with Gateway-mode local state and does not require browser access, account binding, cloud sync, organization IDs, or Cookies.

## Required inputs

- All Projects and conversations, or an explicit selection.
- ZIP or unpacked package destination.
- Project-file policy: `safe`, `all`, or `none`.
- Cowork root only when automatic defaults do not match the installation.

Default to `safe`. It excludes source-control internals, dependencies, `.env` files, credential-like files, private keys, symlinks, and oversized individual files.

## Workflow

1. Run a read-only preflight and inventory:

   ```bash
   node "$CLI" doctor --workflow cowork
   node "$CLI" cowork inventory
   ```

2. Present Project/session counts and resolve exact selectors before writing.

3. Recommend quitting Claude Desktop before the final export so JSONL, metadata, uploads, outputs, and `spaces.json` form one consistent snapshot.

4. Export everything:

   ```bash
   node "$CLI" cowork export \
     --zip-out /absolute/cowork-backup.zip \
     --projects all \
     --conversations all \
     --project-files safe
   ```

5. Or select exact names/IDs:

   ```bash
   node "$CLI" cowork export \
     --zip-out /absolute/selected.zip \
     --projects "Project A,PROJECT-ID" \
     --conversations "Conversation title,SESSION-ID" \
     --project-files safe
   ```

6. Validate the finished ZIP:

   ```bash
   node "$CLI" cowork validate --package /absolute/cowork-backup.zip
   ```

## Project-file policies

- `safe`: recommended general backup; apply sensitive-path exclusions.
- `all`: include every regular Project file while still excluding symlinks. Use only after the user confirms the Project tree is safe to archive.
- `none`: preserve Project/session relationships without copying working-folder contents.

Session uploads and outputs are independent of `--project-files` and remain included except for transient lock and temporary files.

## Verification

Require `ok: true`, `complete: true`, zero validation errors, and a reported SHA-256 for the ZIP. Report skipped Project files and their exclusion reasons without printing sensitive file contents.
