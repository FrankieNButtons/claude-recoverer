# Account-export rescue

Use this workflow to construct a portable recovery package from an official Claude account export. The export is the core data source for complete rescue because it supplies the account's conversation text, identifiers, timestamps, and exported Project records. It may not contain original online file binaries or enough evidence to prove every Project-to-conversation relationship.

## Contents

- [Initial interview](#initial-interview)
- [Recovery condition classification](#recovery-condition-classification)
- [Required inputs](#required-inputs)
- [Organization resolution](#organization-resolution)
- [Workflow](#workflow)
- [Classification and completeness](#classification-and-completeness)
- [Selection](#selection)

## Initial interview

Use a compact four-decision flow. Do not repeat a question already answered by the request or supplied artifact.

1. If the user asks for account rescue without a source, ask only for the official Claude full-account export directory or ZIP. If it is already supplied, immediately run the read-only account preflight. A valid source advances automatically; an invalid or unsafe source stops with the CLI error and a request for another export. Do not normalize, repair, or manually extract a rejected ZIP.
2. After preflight succeeds, run read-only AuthProvider and User-Agent discovery without a separate permission question. The explicit request to build a complete rescue package authorizes this local capability listing, but not access to any Profile. Present one combined choice containing every discovered browser Profile plus `cookie-input`. Recommend local Cookie input, and state that Browser Profile authentication is currently verified on macOS only. On Windows, present Cookie input first and do not recommend Profile access.
3. Require one exact authentication selection, then verify it. Local Cookie input keeps plaintext out of chat and returns a short-lived credential path. Profile selection authorizes access only to that exact Profile. Authentication returns safe Organization identities for automatic resolution.
4. Unless the user specifies otherwise, use all Projects and conversations and create a unique destination under the current directory. The request to build or rescue is already authorization to write and validate that package; do not ask separately for destination, scope, or package construction. Stop after packaging. Cowork import remains a second, independent authorization.

This flow normally needs only: source request when absent, authentication-method selection, Organization selection only when genuinely ambiguous, and an optional later Cowork-import decision.

## Recovery condition classification

Classify the available inputs before choosing commands:

| Available sources | Classification | Allowed expectation |
| --- | --- | --- |
| Official export plus a login that can view or download | Best complete rescue | Use the export as the main dataset and the selected AuthProvider to supplement Project membership and original online files. |
| Official export only | Offline recovery | Only after the user confirms there is no usable login, refuses discovery, or explicitly accepts incompleteness, use `--membership-policy offline --acknowledge-incomplete-offline`. The package is structurally valid but `complete: false`; do not invent Project membership or original binaries. |
| View/download-capable login only | Partial online rescue | Recover only known resources for which sufficient identifiers and paths are available. Version 0.2.2 does not perform bulk account rescue without an export. |
| Neither source | Missing recovery data source | Stop and request an official export or an accessible authenticated source. |

The official ZIP can be used directly; do not manually extract it:

```bash
node "$CLI" doctor --workflow account --export-zip /absolute/official-export.zip --json
node "$CLI" account inventory --export-zip /absolute/official-export.zip ...
node "$CLI" account prepare --export-zip /absolute/official-export.zip \
  --destination-parent /absolute/existing-parent ...
```

The CLI uses private temporary extraction, requires one recognizable export
root, and cleans temporary data on success and failure. It never modifies the
source ZIP. Do not pre-create the final directory under the destination parent.

## Required inputs

- Official export directory containing `conversations.json` and any `projects/*.json` files, or the original ZIP for controlled CLI extraction.
- Destination directory for the unpacked package or final ZIP.
- Selection: all Projects and conversations, or exact names/UUIDs.
- An explicitly selected AuthProvider that can still reach `claude.ai`, when authenticated enrichment and output downloads are required.
- Organization UUID only when automatic resolution fails or remains ambiguous.

Do not request a password, API key, Cookie value, or copied request header.

If the source is a ZIP, preserve the original and pass it directly through
`--export-zip`. The CLI performs bounded private extraction and verifies that
one selected root contains `conversations.json`. If a pre-existing extracted
directory is also supplied, pass it with `--export-dir` and preserve the ZIP as
Organization evidence even if the extracted root
has an ordinary name.

`account inventory` and `account prepare` require an explicitly selected
authenticated Provider for `strict` and `best-effort`. With a valid export but
no Provider, run the read-only capability listing and let the user select from
all discovered Profiles and Cookie input. Do not infer that offline is desired.
Use offline only after available methods fail or explicit acceptance, and pass
`--acknowledge-incomplete-offline`.
With a Provider but no export, route only known output metadata to
[output-recovery.md](output-recovery.md).

## Organization resolution

Do not expect the Organization UUID to appear in `conversations.json` or `projects/*.json`. Resolve it automatically in this order:

1. use a strictly validated explicit `--organization-id` when supplied;
2. inspect the export root, at most two necessary parent directories, and an explicitly supplied original ZIP filename for strict `data-<uuid>-...` naming;
3. use the same selected AuthProvider to query `/api/organizations`; select one Organization automatically, or match multiple Organizations against exported Project UUIDs;
4. inspect only explicitly supplied trusted recovery Manifests, supported local metadata, or `https://claude.ai/api/organizations/<uuid>/...` URLs.

A path that does not match the official naming pattern only makes directory inference unavailable. Do not claim the directory was renamed, scan arbitrary path text, or ask the user immediately. Continue with the authenticated API and trusted metadata. When several Organizations are returned, use exported Project UUID probes to identify a unique match. A candidate for which every exported Project probe is a definite mismatch must not be retained when another candidate is a proven match. Ask only when the resolver returns `ORGANIZATION_ID_REQUIRED` or `ORGANIZATION_SELECTION_REQUIRED`; do not make the user select when one candidate is uniquely proven.

Keep an explicit UUID when lower-priority evidence conflicts and report the non-secret `ORGANIZATION_EVIDENCE_CONFLICT` warning. Never silently switch Organizations.

## Workflow

Set `CLI` to the absolute bundled launcher path.

1. Run the read-only preflight immediately after receiving the source:

   ```bash
   node "$CLI" doctor --workflow account --export-dir /absolute/export
   ```

2. Follow [authentication.md](authentication.md), run the read-only Provider and User-Agent discovery commands, present all available methods together, and obtain one exact selection. Recommend `cookie-input`. Do not separately ask whether a browser exists or whether discovery may run.

3. Inventory the account export and authenticated Project membership:

   ```bash
   node "$CLI" account inventory \
     --auth-provider PROVIDER-ID \
     --export-dir /absolute/export \
     --export-zip /absolute/data-organization-export.zip \
     --membership-policy strict \
     --membership-concurrency 2
   ```

4. Prepare the unpacked package. Default to preserving all exported content:

   ```bash
   node "$CLI" account prepare \
     --auth-provider PROVIDER-ID \
     --export-dir /absolute/export \
     --export-zip /absolute/data-organization-export.zip \
     --bundle-dir /absolute/account-package \
     --projects all \
     --conversations all \
     --membership-policy strict
   ```

   For every selected Project, preparation also embeds Description, Instructions,
   Memory, exported documents, and authenticated binary knowledge files under that
   Project bundle. No second Project-context directory is required.

5. Validate before packing:

   ```bash
   node "$CLI" account validate --package /absolute/account-package
   ```

   Require `projectContextsComplete: true` for a complete Project rescue. A package
   can still be archived when false, but the missing Project knowledge must be
   reported explicitly.

6. Create the ZIP:

   ```bash
   node "$CLI" account pack \
     --bundle-dir /absolute/account-package \
     --zip-out /absolute/account-package.zip
   ```

   Default packing requires structural validity (`ok: true`) and permits
   `complete: false`. Use `--require-complete`, `--require-original`, or
   `--require-project-context-complete` only when the user explicitly requires
   that stronger condition.

7. Validate the ZIP independently:

   ```bash
   node "$CLI" account validate --package /absolute/account-package.zip
   ```

Stop after packaging unless the user also asks to import it into Cowork.

When destination and scope are omitted, select all content and use
`--destination-parent` with the current directory so the CLI creates a unique
package path. Do not ask the user to restate these defaults and do not pre-create
the final directory.

Every authenticated command must repeat the exact `--auth-provider PROVIDER-ID` selected by the user. For `cookie-file`, also pass `--cookie-file /absolute/path`; for `remote-cdp`, also pass the explicitly selected local `--cdp-endpoint`. Do not rediscover or substitute a provider mid-workflow without new user selection.

Use `--membership-policy best-effort` only when the user wants successful
membership evidence retained despite individual Project failures. It waits for
all selected Projects, records each failure, and creates an incomplete package.
The default `strict` policy also waits for every selected Project, then returns
`PROJECT_MEMBERSHIP_INCOMPLETE` and leaves the formal destination unchanged when
any required membership evidence failed.
Use `--membership-policy offline --acknowledge-incomplete-offline` without any
Provider only after the user explicitly accepts incomplete offline recovery. It
prohibits all network access, preserves output metadata, marks references
`blocked`, schedules zero download tasks, and emits one aggregate preparation
progress record rather than one failure per output. `--membership-concurrency`
defaults to 2 and accepts 1–8; it does not
change `--concurrency`, which continues to control output downloads.

## Classification and completeness

- Project conversations are assigned using authenticated Project membership.
- `confirmed-standalone` conversations still appear in the current account and are not assigned to a Project.
- `export-only` conversations exist in the official export but no longer appear in authenticated account listings.
- `unclassified` conversations cannot be proven standalone because membership
  scope was partial, offline, or failed. Store them separately and never import
  them as standalone by default.
- `membershipComplete` reports whether every requested membership endpoint
  completed. `membershipEvidence.accountWide` reports whether the scope covered
  every exported Project.
- `ok` means the package structure validates; `complete` means the represented
  recovery data is complete. Offline and failed best-effort packages may be
  `ok: true` and `complete: false`.
- `complete` covers the selected recovery range.
- `activeComplete` covers the currently recoverable Projects plus confirmed standalone conversations.
- `originalOutputsComplete` requires every selected original output binary.
- `recoveryOutputsComplete` accepts verified downloaded or reconstructed assets;
  reconstructed assets never count as originals.
- `projectContextsComplete` covers every selected Project's native context and
  knowledge files.

Missing, failed, blocked, and unavailable output records and incomplete Project
context reduce completeness without making `ok` false. Referenced files that
are absent, outside the package, or hash-invalid remain structural failures.

New output provenance records the fetch key, remote path, and every resource UUID
that referenced that task. One UUID is `identity-exact`. Multiple UUIDs sharing
one conversation path form one `shared-path` task and are
`identity-ambiguous`: the physical binary is recoverable, but the package does
not claim that each UUID's historical version was independently downloaded.
Therefore ambiguous references can satisfy `recoveryOutputsComplete` but not
`originalOutputsComplete`. Older schema-version-1 assets without provenance
remain readable under their original completeness semantics.

The schema and validator can represent a separately produced `reconstructed`
asset, but version 0.2.2 has no supported automatic reconstruction command and does not
execute exported JS, Python, or shell generation traces.

An account package may be useful and fully restorable for active data when `activeComplete` is true even if inaccessible export-only outputs make `complete` false. Report both values.

## Selection

Use exact Project names/UUIDs and conversation titles/UUIDs. Use `none` to omit a category. Prefer `confirmed-standalone` rather than `all` when importing currently confirmed standalone history.

Do not import export-only conversations by default. Keep them archived unless the user explicitly accepts their provenance and missing-output limitations.
Never import `unclassifiedConversations` as standalone. Expand authenticated
membership evidence first, then rebuild the package.
