# Troubleshooting

Use read-only checks before opening implementation source.

## ZIP source failures

Pass an official archive with `--export-zip`; do not bypass ZIP safety checks
with an ad-hoc extractor. `EXPORT_ROOT_NOT_FOUND` means no bounded export root
was recognized. `EXPORT_ROOT_AMBIGUOUS` means more than one was found.
`ZIP_PATH_REJECTED`, `ZIP_SYMLINK_REJECTED`, `ZIP_ENCRYPTION_UNSUPPORTED`,
`ZIP_DUPLICATE_PATH_REJECTED`, `ZIP_HEADER_MISMATCH`, and ZIP limit errors are
hard safety failures. Preserve the source unchanged and request a clean export.
Legal local-header ZIP64 size placeholders are resolved from a well-formed
`0x0001` extra field before comparison with ordinary central-directory sizes.
`ZIP_HEADER_MISMATCH` therefore means the effective name, flags, method, CRC,
or sizes still disagree after valid fields are resolved. Do not repair,
normalize, or repackage an official export ZIP; retain it as the source artifact.

## Destination safety

`PACKAGE_DESTINATION_NOT_EMPTY` includes `suggestedDestination`, `nextActions`,
and `safeToDelete: false`. Use a new path or `--destination-parent`; never
delete the reported directory automatically. A `.failed-*` stage is diagnostic
evidence, not the formal package.

## Cowork discovery states

- `COWORK_INSTALLATION_NOT_FOUND`: no installation candidate was found.
- `COWORK_NOT_INITIALIZED`: a candidate exists but has no readable spaces index.
- `COWORK_STATE_INSUFFICIENT`: `spaces.json` exists but no usable template
  session exists yet.
- `COWORK_PERMISSION_DENIED`: local state cannot be read.
- `COWORK_ROOT_INVALID`: an explicit root is missing or not a directory.

Follow the returned stable `nextActions`: start Claude Desktop, create a
standalone Cowork conversation, create a Project and conversation inside it,
quit Claude Desktop completely, retry, then provide `--cowork-root` if needed.

## Authentication providers

- `AUTH_PROVIDER_SELECTION_REQUIRED`: run `auth discover`, present non-secret descriptors, and ask the user to select one.
- Browser profile unavailable: verify the reported browser/profile name. Do not assume a discovered profile is logged in and do not ask for Cookie plaintext.
- CDP timeout: verify the explicitly selected local endpoint or browser executable; terminate only the temporary process created by the CLI.
- Cookie-file failure: ask only for a corrected local path or permissions. Do not open or summarize the file.
- HTTP 401/403: distinguish an expired session, Cloudflare state, account authorization, and a file that no longer belongs to the current session. Do not loop downloads indefinitely.
- `CLAUDE_REQUEST_FAILED`: inspect only `causeCode`, `attempts`, `phase`, and
  `resourceType`. Recognized GET/HEAD transport failures are already retried up
  to three total attempts; unknown transport failures and HTTP responses are not.
- `CLAUDE_ENDPOINT_INPUT_INVALID`: the CLI rejected an empty/control-character
  Organization, Project, conversation, output path, or pagination value before
  making a request. Correct the source metadata; do not retry the malformed URL.

## Account export

- Missing `conversations.json`: verify the selected export root or pass the original ZIP directly with `--export-zip`.
- `ORGANIZATION_ID_REQUIRED`: no reliable Organization candidate was found. Confirm the export root or original ZIP path, then use the already selected AuthProvider and trusted metadata before asking for a UUID.
- `ORGANIZATION_SELECTION_REQUIRED`: multiple safe candidates remain. Present only Organization IDs, names, and match states, then ask the user to choose; never select the first result.
- `ORGANIZATION_ID_INVALID`: correct the explicit UUID format. Do not fall back silently to another Organization.
- `ORGANIZATION_EVIDENCE_CONFLICT`: keep the explicit or otherwise higher-priority result and report the conflicting non-secret UUID evidence without switching.
- Export path does not match `data-<uuid>-...`: treat only directory inference as unavailable. Do not claim the path was renamed and do not stop before trying `/api/organizations` and trusted metadata.
- Unknown Project membership: authenticated Project listing may be unavailable; preserve export-only provenance and do not invent Project relationships.
- `PROJECT_MEMBERSHIP_INCOMPLETE`: all selected Project checks have completed,
  but at least one failed. Review `projectMembershipFailures`; rerun `strict`
  after access stabilizes, or obtain authorization before using `best-effort`.
- `--projects none`: no Project endpoint is queried. If multiple Organizations
  remain ambiguous, select an Organization explicitly; do not widen Project scope.
- `best-effort` or `offline`: expect `ok: true` with `complete: false`. Unknown
  conversations belong in `unclassifiedConversations`, not `standalone`.
- `OFFLINE_INCOMPLETE_ACKNOWLEDGEMENT_REQUIRED`: browser availability or the
  user's acceptance has not authorized degraded offline recovery. Ask the fixed
  browser/discovery questions; use `--acknowledge-incomplete-offline` only after
  explicit acceptance.
- Offline output totals: `resourceReferences` may be nonzero while
  `downloadTasks` remains zero. The references must be `blocked`, not synthetic
  HTTP or transport failures.
- Shared-path outputs: one fetch key can list several resource UUIDs. Preserve
  `identity-ambiguous` provenance and do not reinterpret one binary as several
  independently verified historical versions.
- Missing outputs: distinguish unavailable original binaries from reconstructed files. The current CLI does not automatically reconstruct them. Use `--allow-missing-outputs` only with explicit acceptance.
- Incomplete Project context: inspect `contextCaptureError`, unresolved knowledge files, and `projectContextsComplete`. Rebuild while authenticated when possible; use `--allow-incomplete-project-context` only with explicit acceptance.
- `PACKAGE_INCOMPLETE`: structural validation passed, but the selected recovery scope is incomplete. Archive without the strict flag or obtain the missing data.
- `ORIGINAL_OUTPUTS_INCOMPLETE`: one or more original binaries are missing or represented only by reconstructed assets.
- `PROJECT_CONTEXTS_INCOMPLETE`: one or more selected Project contexts are incomplete. Do not treat this as a broken package unless a referenced context file or hash is invalid.

## Cowork

- Missing `spaces.json`: verify the Cowork root and that Cowork has been started at least once.
- Missing template session: create one harmless local Cowork session, quit Claude Desktop, then retry.
- Ambiguous title: select by exact Project/session ID.
- Project name conflict: do not merge automatically. Ask for a different target or explicit conflict handling.
- Project context match count is zero or greater than one: require exactly one Cowork Space with the exact Project name; do not use fuzzy matching.
- Validation passes but preview fails: verify output placement, JSONL presentation records, exact filenames, hashes, and target-native metadata. Do not replace the original file with extracted text.

## Package integrity

- Hash mismatch: stop. Preserve the source package and identify the exact file.
- Path escape, malformed asset status, or missing referenced asset: stop. These
  are structural failures (`ok: false`), unlike a declared unavailable asset.
- ZIP contains AppleDouble `._` records: repack with resource forks and extended attributes disabled.
- Repeat import creates duplicates: stop additional imports and inspect provenance IDs and deterministic mapping.
- `PACKAGE_DESTINATION_NOT_EMPTY`: choose a new destination or explicitly approve
  `--force`. Preparation builds and validates staging before replacing the formal
  directory.
- `PACKAGE_DESTINATION_CHANGED`: the destination gained content while staging was
  building. Nothing is removed; inspect the destination and retry explicitly.
- `PACKAGE_STAGING_VALIDATION_FAILED`: the formal destination was not replaced.
  Inspect the sanitized `.failed-*` directory when reported; it contains
  `failure.json` but no root account Manifest and is not importable.

Read large source files only after reproducing the failure with the smallest safe command and capturing its structured JSON result.

Keep official exports and existing recovery bundles read-only. Reproduce,
extract, validate ZIPs, and test packing only in new temporary destinations.
