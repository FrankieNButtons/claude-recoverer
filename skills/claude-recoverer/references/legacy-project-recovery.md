# Legacy single-Project conversation recovery

Use this advanced compatibility workflow only when the user explicitly wants an older one-Project conversation bundle or a full account package cannot be prepared. It does not by itself restore Project Description, Instructions, Memory, or Project knowledge files. Prefer [project-complete-recovery.md](project-complete-recovery.md) for complete Project restoration.

## Prepare

```bash
node "$CLI" project prepare \
  --auth-provider PROVIDER-ID \
  --project-id UUID \
  --export-dir /absolute/export \
  --bundle-dir /absolute/project-bundle
```

This phase requires one explicitly selected AuthProvider. Apply the same Cookie privacy rules as account rescue.

## Validate

```bash
node "$CLI" project validate --bundle-dir /absolute/project-bundle
```

## Apply

Quit Claude Desktop and preserve a Cowork backup first:

```bash
node "$CLI" project apply \
  --bundle-dir /absolute/project-bundle \
  --project-folder /absolute/project-folder
```

Validate again and inventory Cowork after applying.

The current CLI has no supported reconstruction command. Do not execute exported
JS, Python, or shell generation traces. If an original output is unavailable,
preserve the failure. The schema can represent an externally produced,
explicitly labeled reconstructed asset, but producing one is outside this
release workflow.
