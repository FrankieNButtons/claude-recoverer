# Claude recovery workflows

The toolkit deliberately keeps two recovery paths. They share one dispatcher,
but they have different sources and must not be substituted for one another.

## 1. Rescue a web account export

Use this first when the source account is disabled, unavailable, or only partly
accessible. It reads the official export, uses the signed-in browser session
only while preparing the package, downloads still-available output binaries
and Project knowledge files, and compiles Project context plus Project and
standalone conversations into Cowork-native records.

```bash
node claude-recovery.mjs web inventory \
  --auth-provider PROVIDER-ID \
  --export-dir /path/to/claude-export

node claude-recovery.mjs web prepare \
  --auth-provider PROVIDER-ID \
  --export-dir /path/to/claude-export \
  --bundle-dir /path/to/account-package

node claude-recovery.mjs web pack \
  --bundle-dir /path/to/account-package \
  --zip-out /path/to/account-package.zip
```

The resulting ZIP is the self-contained archival source of truth. Import does
not need the original export, browser, account, or network. Cookie values, browser
databases, OAuth state, audit keys, and machine credentials are never stored in
it. See `ACCOUNT_RECOVERY_V1.md` for selectors and import details.

## 2. Export or migrate an existing local Cowork

Use this after conversations already exist in Cowork, whether they are native
or were restored by the web workflow.

```bash
node claude-recovery.mjs cowork inventory

node claude-recovery.mjs cowork export \
  --zip-out /path/to/cowork-backup.zip \
  --projects all \
  --conversations all \
  --project-files safe
```

`--projects` selects Cowork Projects. `--conversations` selects standalone
sessions. Both accept `all`, `none`, exact names/titles, or source IDs.

Before importing on the destination Mac, start Cowork once so the destination
has a valid local template, then quit Claude Desktop and run:

```bash
node claude-recovery.mjs cowork validate \
  --package /path/to/cowork-backup.zip

node claude-recovery.mjs cowork import \
  --package /path/to/cowork-backup.zip \
  --projects all \
  --conversations all \
  --project-root /path/for/restored/projects
```

The importer preserves the raw transcript record order and session assets,
creates deterministic target IDs, rewrites machine-specific absolute paths,
and treats repeat imports as already present. See `COWORK_PORTABLE_V1.md` for
the package layout and Project-file policies.

## Recommended lifecycle

1. Preserve the original official export unchanged.
2. Build and validate the web/account recovery ZIP while authenticated access
   still works; this is the disaster-recovery artifact for a disabled account.
3. Import selected Projects and conversations into Cowork.
4. Export the resulting local Cowork to a second ZIP for ordinary migration and
   future incremental or selective transfers.
5. Keep both ZIPs. The account ZIP preserves web-export provenance; the Cowork
   ZIP preserves the exact local state after restoration.

The local Cowork path never needs account cookies. The web path may need a live
signed-in browser session during preparation, but the finished package does not.
