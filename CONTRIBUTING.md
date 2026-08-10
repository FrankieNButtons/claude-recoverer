# Contributing

Issues, platform validation, sanitized fixtures, tests, and Cowork import
adapters are welcome.

## Before submitting

1. Never include real Cookies, authentication headers, signed URLs, account
   exports, recovery packages, Cowork state, user documents, or private IDs.
2. Use only invented identifiers and synthetic content in tests.
3. Preserve the distinction between original downloaded files and reconstructed
   outputs.
4. Keep recovery packages pure data and authentication inside `AuthProvider`.
5. Run the complete local verification:

   ```bash
   npm run check
   npm test
   npm run build:skill
   npm run verify:skill
   npm run release:skill
   ```

Report the operating system, Node.js version, workflow, package schema/version,
and exact non-secret error code. Use a private Security Advisory for anything
that may expose credentials or recovered private data.
