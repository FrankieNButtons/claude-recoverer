# Claude account recovery v1

This workflow turns one Claude account export into a portable, selectable Cowork recovery package. Each Project and each standalone conversation remains an independent subbundle.

## Recovery model

1. Read `projects/*.json` and `conversations.json` from the account export.
2. Resolve the Project selection first. In `strict` or `best-effort`, use one explicitly selected AuthProvider to query only selected Project membership and, for account-wide scope, the current account conversation list. `offline` creates no Provider and performs no network requests. Workflows receive only ClaudeSession request methods; Cookie values are never written to the package or logs.
3. Classify conversations as:
   - Project: returned by a Project conversations endpoint.
   - confirmed-standalone: returned by the current account conversation endpoint and not assigned to a Project.
   - export-only: present in the export but absent from the current account endpoint.
   - unclassified: Project membership is offline, partial, failed, or not account-wide; never import these as standalone.
4. Download output-file binaries through the authenticated `wiggle/download-file` endpoint. Preserve upload names, UUID metadata, prompts, visible thinking/progress blocks, tool calls/results, assistant returns, and output-file presentation records.
5. Embed each selected Project's Description, Instructions, Memory, exported documents, and authenticated binary knowledge files as a self-validating context package.
6. Compile all content into independent Project or conversation subbundles, validate hashes and transcript structure, then ZIP the package.
7. Import all or a selected subset into Cowork. Deterministic mappings and exact existing-session adoption make repeat imports idempotent.

## Commands

Inventory without writing a package:

```bash
node account-recovery-v1.mjs inventory \
  --auth-provider PROVIDER-ID \
  --export-dir /path/to/export \
  --membership-policy strict \
  --membership-concurrency 2
```

Prepare all exported content:

```bash
node account-recovery-v1.mjs prepare \
  --auth-provider PROVIDER-ID \
  --export-dir /path/to/export \
  --bundle-dir /path/to/account-package \
  --membership-policy strict
```

Use `best-effort` to retain successful Project membership with an incomplete
package, or `offline` to preserve official-export evidence without authentication
or network access. `--concurrency` remains download concurrency;
`--membership-concurrency` is independent and defaults to 2.

Validate, list, and package:

```bash
claude-recoverer account validate --package /path/to/account-package
claude-recoverer account list --package /path/to/account-package
claude-recoverer account pack \
  --bundle-dir /path/to/account-package \
  --zip-out /path/to/account-package.zip
```

Import every conversation that the signed-in account still confirms exists:

```bash
claude-recoverer account import \
  --package /path/to/account-package.zip \
  --projects all \
  --conversations confirmed-standalone \
  --import-backup-dir /path/to/import-backup
```

Select content using comma-separated UUIDs or exact names/titles:

```bash
claude-recoverer account import \
  --package /path/to/account-package.zip \
  --projects "Project A,PROJECT-UUID" \
  --conversations "Conversation title,CONVERSATION-UUID"
```

Use `--projects none` or `--conversations none` to omit a category. `export-only` is an explicit selector and is not included in the recommended active-account import.

## Package layout

```text
account-package/
  manifest.json
  IMPORT.md
  account/
  reports/
  projects/<project-uuid>/
    manifest.json
    project.json
    cowork-mapping.json
    context/
      manifest.json
      instructions.md
      memory.md
      docs/...
      files/...
    conversations/<conversation-uuid>/conversation.json
    assets/outputs/...
  standalone/<conversation-uuid>/
    manifest.json
    conversation.json
    cowork-mapping.json
    assets/outputs/...
  unclassified/<conversation-uuid>/
    manifest.json
    conversation.json
    assets/outputs/...
```

`ok` describes structural validity. `complete` describes data completeness and is
false for offline or failed best-effort packages. `membershipStatus`,
`membershipComplete`, structured `membershipEvidence`,
`projectMembershipFailures`, and `unclassifiedConversations` preserve the
membership outcome. Legacy schema-version-1 packages with string
`membershipEvidence` remain readable. `activeComplete` describes Projects plus
confirmed standalone conversations only. `projectContextsComplete` describes the
embedded native context and knowledge files for every selected Project.

## Restoration details

- Uploads: the original filename, UUID, extracted-content metadata, and `<uploaded_files>` label remain attached to the original human turn. An unavailable upload binary is not fabricated.
- Thinking/progress: exported thinking blocks and tool-use/tool-result blocks are compiled into the same assistant turn and in source order, producing Cowork's native progress presentation.
- Outputs: downloaded binaries are placed in the restored session `outputs` directory and presented immediately after the assistant response that created them.
- Project context: import applies Description, Instructions, native Memory, exported documents, and binary knowledge files from the package without browser or network access.
- Reconstructed outputs: when the source binary is gone but the export preserves an exact generator program, replayed files are explicitly marked `reconstructed` with provenance and SHA-256 hashes.
- Repeat imports: Project/session IDs are deterministic. Previously restored standalone sessions are adopted only when their exact title and first human message match, or when they already carry the source conversation UUID.
