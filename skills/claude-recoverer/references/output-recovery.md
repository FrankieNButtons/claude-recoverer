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
     --organization-id UUID \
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
  --organization-id UUID \
  --conversation-id UUID \
  --remote-path /mnt/user-data/outputs/exact-name.docx \
  --out /absolute/exact-name.docx
```

The UUID identifies the exported resource metadata; the original binary download endpoint is derived from the conversation and exact output path. Do not assume `/files/{uuid}/contents` returns the original binary.

If the endpoint returns an unavailable status, record the exact failure. Do not fabricate the binary. Generator replay is experimental and must be reported as reconstructed provenance, never as an original download.
