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

- `complete`: every archived item and requested output is complete;
- `activeComplete`: all currently confirmed Project and standalone content is complete.
- `projectContextsComplete`: every selected Project's Description, Instructions, Memory, exported documents, and authenticated knowledge files are complete.

Do not describe a package as fully complete without naming which completeness field supports that claim.

## Integrity

Treat manifest hashes as the source of truth for copied transcripts and assets. ZIP validation must extract to a temporary directory, validate the unpacked manifest and files, and remove the temporary directory afterward.

Do not expose raw private conversation text merely to summarize package structure.
