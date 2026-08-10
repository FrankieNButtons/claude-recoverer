# Package inspection

Use inspection workflows when the user wants contents, completeness, selections, hashes, or compatibility without importing.

## Identify the package kind

Run the matching `validate` command. Do not select an importer based only on the ZIP filename.

```bash
node "$CLI" account validate --package /absolute/package.zip
node "$CLI" cowork validate --package /absolute/package.zip
```

Only one package type should validate successfully. Use `list` with that type:

```bash
node "$CLI" account list --package /absolute/package.zip
node "$CLI" cowork list --package /absolute/package.zip
```

## Report

Report package type, package ID or organization ID, Projects, embedded Project context, native Cowork Project state, Project conversations, standalone conversations, transcript counts, uploads, outputs, Project files, hashes, validation errors, and completeness.

For account packages, distinguish:

- `ok`: schema, references, package boundaries, present files, and hashes are structurally valid;
- `complete`: all selected recovery data is complete;
- `activeComplete`: all currently recoverable Project and confirmed standalone data is complete;
- `originalOutputsComplete`: every selected output has a verified original download;
- `recoveryOutputsComplete`: every selected output has either a verified original download or a verified reconstructed asset;
- `projectContextsComplete`: every selected Project's Description, Instructions, Memory, exported documents, and authenticated knowledge files are complete.
- `membershipStatus` and `membershipComplete`: whether the requested online
  membership evidence completed;
- `membershipEvidence`: policy, source, scope, account-wide coverage, requested
  and successful Project IDs, and active-conversation status;
- `projectMembershipFailures` and `unclassifiedConversations`: safe diagnostics
  and conversations that must not be treated as standalone.

Schema version 1 accepts both the legacy string `membershipEvidence` and the new
structured object. Missing reliability fields in an older package do not by
themselves make `validate`, `list`, or `import` fail. `ok` reports structural
validity; `complete` separately reports data completeness.

Output statistics use mutually exclusive terminal counts: `total`,
`downloaded`, `reconstructed`, `blocked`, `missing`, and `failed`.
`unavailable` is the derived sum of `blocked + missing + failed`; never add it
again to `total`. A reconstructed asset can satisfy
`recoveryOutputsComplete`, but never `originalOutputsComplete` or the legacy
derived `outputDownloadsComplete` field.

Output task statistics separately report `resourceReferences`, `downloadTasks`,
`downloadedTasks`, `sharedPathGroups`, and `ambiguousResourceReferences`.
`legacyResourceReferences` counts readable schema-version-1 records created
before provenance was introduced. A shared path is fetched once even when
several resource UUIDs reference it. Those references are identity-ambiguous,
so a successful shared-path fetch can satisfy `recoveryOutputsComplete` but not
`originalOutputsComplete`; it must never be described as independently recovered
historical versions.

The validator accepts a correctly referenced and hashed `reconstructed` asset,
but this release does not provide an automatic reconstruction command and never
executes exported generation scripts.

An unavailable output, an original endpoint returning 404/410, or incomplete
Project context makes the package incomplete without making it structurally
invalid. A missing referenced file, path escape, malformed status, invalid
hash, or broken Project-context reference makes `ok: false`.

Default account packing requires only `ok: true`:

```bash
node "$CLI" account pack --bundle-dir /absolute/package --zip-out /new/output.zip
```

Use strict requirements only when requested:

```bash
node "$CLI" account validate --package /absolute/package --require-complete
node "$CLI" account pack --bundle-dir /absolute/package --zip-out /new/output.zip --require-original
node "$CLI" account pack --bundle-dir /absolute/package --zip-out /new/output.zip --require-project-context-complete
```

Strict failures use `PACKAGE_INCOMPLETE`,
`ORIGINAL_OUTPUTS_INCOMPLETE`, or `PROJECT_CONTEXTS_INCOMPLETE`.

Do not describe a package as fully complete without naming which completeness field supports that claim.

## Integrity

Treat manifest hashes as the source of truth for copied transcripts and assets. ZIP validation must extract to a temporary directory, validate the unpacked manifest and files, and remove the temporary directory afterward.

Treat source exports and existing bundles as read-only inputs. Write every test
ZIP, extraction, repair, and forward-test result to a newly created temporary
or user-approved destination.

Do not expose raw private conversation text merely to summarize package structure.
