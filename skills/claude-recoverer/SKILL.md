---
name: claude-recoverer
description: Build, validate, inspect, pack, and selectively import Claude account-export recovery packages; completely restore Claude Projects with their related conversations, description, instructions, memory, exported documents, and authenticated knowledge files; recover still-accessible Claude output files through an existing local browser session without exposing Cookie values; and inventory, back up, export, validate, or migrate Claude Desktop Cowork Projects and standalone conversations. Use for disabled or banned Claude account rescue, official Claude export recovery, full Project recovery, missing output attachments, Cowork backup or restore, Project or conversation migration, recovery ZIP validation, and Gateway-mode local Cowork portability.
---

# Claude Recoverer

Use the bundled launcher as the deterministic execution engine. Keep account-export rescue and local Cowork portability as separate workflows even when they share the same CLI.

## Run the CLI

Resolve this Skill's directory, then invoke:

```bash
CLI="<absolute-skill-directory>/scripts/claude-recoverer.mjs"
node "$CLI" --help
```

Set `CLI` this way before using commands in the references. Use absolute paths for packages, exports, Cowork roots, Project roots, and destinations.

Wait patiently for long-running commands. If the execution tool returns a live session ID without an exit code, keep polling that same session until it returns an exit code, a final structured result, or an explicit error. Do not rerun the command or report failure merely because progress output pauses.

Do not read the large implementation files during a normal recovery. Run the launcher, its `--help`, `doctor`, `inventory`, `list`, and `validate` commands. Read implementation source only when the user asks to change the CLI or an error remains unexplained after following [troubleshooting.md](references/troubleshooting.md).

## Initial account-rescue workflow

For account rescue, ask in this fixed order:

1. Establish whether an official full-account export directory or ZIP is available and obtain its local path. Preserve the original ZIP when supplied.
2. Establish whether a signed-in browser can still view Claude conversations or Projects and download files. Do not choose offline mode while browser availability is unknown.
3. When online enrichment is needed, request permission to discover local AuthProviders, then require the user to select one.
4. If automatic browser access is unavailable, accept only an absolute path to a user-created Cookie jar or restricted Cookie JSON file.
5. Confirm the package destination and recovery scope, then obtain separate authorization for package construction and any Cowork import. Offline account recovery additionally requires explicit acceptance of its incomplete result.

Read [account-rescue.md](references/account-rescue.md) for the exact questions and recovery-condition classification. Read [authentication.md](references/authentication.md) before any online action.

## Route the request

- Build a full package from an official account export, especially for a disabled account: read [account-rescue.md](references/account-rescue.md).
- Completely restore one or more Projects, including their conversations and Project-native context: read [project-complete-recovery.md](references/project-complete-recovery.md).
- Back up local Cowork Projects or standalone conversations: read [cowork-backup.md](references/cowork-backup.md).
- Import an account or Cowork package into Cowork: read [cowork-import.md](references/cowork-import.md).
- Recover one still-accessible output binary: read [output-recovery.md](references/output-recovery.md).
- Inspect or validate a package without importing it: read [package-inspection.md](references/package-inspection.md).
- Diagnose access, authentication, path, conflict, or completeness failures: read [troubleshooting.md](references/troubleshooting.md).
- Discover or authorize a browser, local CDP session, or user-created Cookie file: read [authentication.md](references/authentication.md).
- Verify the standalone Skill runtime or run an isolated functional check: read [self-test.md](references/self-test.md).
- Use the older one-Project conversation-bundle workflow only when explicitly requested or when full account preparation is unsuitable: read [legacy-project-recovery.md](references/legacy-project-recovery.md).
- For any browser, Cookie, filesystem, or mutation question: read [permissions-and-privacy.md](references/permissions-and-privacy.md).

Do not claim cross-software import support. The current release targets Claude account exports and Claude Desktop Cowork only.

## Apply the safety sequence

1. Start with read-only discovery: `doctor`, `inventory`, `list`, or `validate`.
2. Identify the exact source, destination, selections, and expected package kind.
3. Validate source data before packaging or importing.
4. Resolve `--projects` before online membership. Keep `--concurrency` for downloads and use `--membership-concurrency` only for membership.
5. Default account rescue to `--membership-policy strict`. A missing selected AuthProvider is not a reason to downgrade. Use `best-effort` only with accepted partial online evidence. Use `offline --acknowledge-incomplete-offline` only after the user says no usable login exists, refuses Provider discovery, or explicitly accepts an incomplete offline package; never classify unknown membership as standalone.
6. Build and validate a recovery package before changing Cowork. Treat `ok` as structural validity and `complete` as data completeness. Allow a structurally valid incomplete account package to be archived by default; use the explicit strict flags in [package-inspection.md](references/package-inspection.md) only when the user requires them.
7. Treat package construction and Cowork import as separate authorizations. Do not import merely because the user asked to build a package.
8. Before import, require Claude Desktop to be quit and preserve a recoverable backup of existing Cowork state.
9. Avoid `--force` unless the user selected the exact replaceable destination.
10. Verify the result with inventory, validation, hashes, and an idempotence check appropriate to the workflow.

Never hand-edit Cowork JSONL or `spaces.json` when a supported CLI workflow can perform the operation.

## Handle online authentication

Follow [authentication.md](references/authentication.md). Never handle credential plaintext. Keep the user's explicitly selected AuthProvider on every subsequent online command; never silently discover, select, or replace a provider.

Resolve the Organization automatically before asking the user. Apply this order: explicit UUID, strict official export directory/parent/ZIP naming, the selected authenticated Provider, then trusted recovery metadata or Claude API URLs. A missing UUID in export JSON or a non-matching directory name is not a reason to ask immediately. Request an Organization only after every reliable source fails or remains ambiguous.

## Request only necessary inputs

- Account rescue: official export directory, package destination, selection, and browser availability. Request an Organization only after automatic resolution returns `ORGANIZATION_ID_REQUIRED` or `ORGANIZATION_SELECTION_REQUIRED`.
- Complete Project restoration: official export directory, exact Project names/UUIDs, one account-package destination, Cowork target paths, and browser availability when binary Project knowledge files must be recovered. Project context is embedded in the account package; do not create an unrelated second package unless performing a repair.
- Cowork backup: selection, package destination, and Project-file policy. Default to `safe`.
- Cowork import: package path, selection, target Project root, and permission to modify the exact Cowork installation.
- Single output: conversation/path metadata or export plus file UUID, destination, and browser availability. Request an Organization only if automatic resolution requires it.

Local Cowork backup and import do not require an account, cloud sync, organization ID, browser access, or Cookies.

`account inventory` and `account prepare` require an explicitly selected Provider
for `strict` and `best-effort`. `offline` requires
`--acknowledge-incomplete-offline`, must not create a Provider or access the
network, and preserves official-export evidence with `complete: false`. A login
without an export supports only known-resource recovery, such as a single output
with sufficient metadata.

## Report the result

Report:

- command phase and whether it succeeded;
- package path and SHA-256 when produced;
- Project, conversation, transcript, upload, output, Project-file, Project-document, and Project-knowledge-file counts when available;
- for account packages, separate Project-conversation, confirmed-standalone, export-only, and unclassified counts; never describe aggregate `standaloneConversationCount` as confirmed standalone;
- Project context status for description, instructions, memory, and knowledge files;
- `complete` and `activeComplete` separately for account packages;
- `originalOutputsComplete`, `recoveryOutputsComplete`, and mutually exclusive output terminal counts;
- resource-reference, download-task, downloaded-task, failed-task, shared-path-group, and ambiguous-resource-reference counts; never describe unavailable resource references as failed HTTP requests or failed download tasks;
- `projectContextsComplete` and Project context terminal counts;
- all unavailable or reconstructed outputs without presenting them as original binaries;
- imported versus already-existing sessions;
- backup location and rollback status for Cowork mutations;
- next required action, if any.

Do not include Cookie values, authentication headers, browser database contents, private account data unrelated to the requested recovery, or raw conversation content in routine progress reports.
