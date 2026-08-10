# Troubleshooting

Use read-only checks before opening implementation source.

## Authentication providers

- `AUTH_PROVIDER_SELECTION_REQUIRED`: run `auth discover`, present non-secret descriptors, and ask the user to select one.
- Browser profile unavailable: verify the reported browser/profile name. Do not assume a discovered profile is logged in and do not ask for Cookie plaintext.
- CDP timeout: verify the explicitly selected local endpoint or browser executable; terminate only the temporary process created by the CLI.
- Cookie-file failure: ask only for a corrected local path or permissions. Do not open or summarize the file.
- HTTP 401/403: distinguish an expired session, Cloudflare state, account authorization, and a file that no longer belongs to the current session. Do not loop downloads indefinitely.

## Account export

- Missing `conversations.json`: verify the selected export root or extract the ZIP first.
- Unknown Project membership: authenticated Project listing may be unavailable; preserve export-only provenance and do not invent Project relationships.
- Missing outputs: distinguish unavailable original binaries from reconstructed files. Use `--allow-missing-outputs` only with explicit acceptance.
- Incomplete Project context: inspect `contextCaptureError`, unresolved knowledge files, and `projectContextsComplete`. Rebuild while authenticated when possible; use `--allow-incomplete-project-context` only with explicit acceptance.

## Cowork

- Missing `spaces.json`: verify the Cowork root and that Cowork has been started at least once.
- Missing template session: create one harmless local Cowork session, quit Claude Desktop, then retry.
- Ambiguous title: select by exact Project/session ID.
- Project name conflict: do not merge automatically. Ask for a different target or explicit conflict handling.
- Project context match count is zero or greater than one: require exactly one Cowork Space with the exact Project name; do not use fuzzy matching.
- Validation passes but preview fails: verify output placement, JSONL presentation records, exact filenames, hashes, and target-native metadata. Do not replace the original file with extracted text.

## Package integrity

- Hash mismatch: stop. Preserve the source package and identify the exact file.
- ZIP contains AppleDouble `._` records: repack with resource forks and extended attributes disabled.
- Repeat import creates duplicates: stop additional imports and inspect provenance IDs and deterministic mapping.

Read large source files only after reproducing the failure with the smallest safe command and capturing its structured JSON result.
