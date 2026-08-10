# Single output-file recovery

Use this workflow to download an original Claude-generated output binary such as DOCX, XLSX, PDF, image, or archive when the authenticated file endpoint remains available.

## Required inputs

Use one of these metadata combinations:

- organization UUID, conversation UUID, and exact `/mnt/user-data/outputs/...` path;
- organization UUID, conversation UUID, and exact filename;
- organization UUID, official `conversations.json`, and file UUID.

Also require a destination and one explicitly selected AuthProvider that can still access `claude.ai`.

Never substitute extracted text for the original binary. Validate file signatures and hashes after download.

## Workflow

1. Run account preflight.
2. Resolve metadata without reading Cookies:

   ```bash
   node "$CLI" output \
     --export-json /absolute/conversations.json \
     --file-uuid UUID \
     --out /absolute/original-name.docx \
     --dry-run
   ```

3. Follow [authentication.md](authentication.md) and obtain authorization for one exact provider.
4. Run the same command without `--dry-run` and with `--auth-provider PROVIDER-ID`.
5. Verify HTTP status, byte count, filename, file signature, and SHA-256.

Direct path form:

```bash
node "$CLI" output \
  --auth-provider PROVIDER-ID \
  --conversation-id UUID \
  --remote-path /mnt/user-data/outputs/exact-name.docx \
  --out /absolute/exact-name.docx
```

The UUID identifies the exported resource metadata; the original binary download endpoint is derived from the conversation and exact output path. Do not assume `/files/{uuid}/contents` returns the original binary.

If the endpoint returns 404, 410, or another unavailable status, record the
asset as `missing`, `failed`, or `blocked`. This is incomplete data, not a
structural package error. Do not fabricate the binary. Importers copy only
already validated `downloaded` or `reconstructed` assets and never replay an
exported `create_file` operation during import. A separately produced
reconstructed asset must retain reconstructed provenance and never count as an
original download. The current release has no supported automatic reconstruction
command and never executes exported JS, Python, or shell generation traces.

When several exported resource UUIDs share the same conversation and exact
remote path, use one fetch task and one physical binary. Record the full UUID
list as `shared-path` and `identity-ambiguous`; do not claim that each UUID was
independently verified as a distinct historical version. Do not construct a
nonexistent UUID-based download endpoint.
