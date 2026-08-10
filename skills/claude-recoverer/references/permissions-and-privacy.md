# Permissions and privacy

Apply the least-authority workflow.

## Permission classes

1. Read-only local inspection: `doctor`, `inventory`, `list`, and `validate`. Proceed when it is within the user's stated source/package scope.
2. Authenticated access: membership queries, original output downloads, and Project knowledge-file capture. Discover providers only with permission, obtain authorization for one exact provider before creating a session, and repeat that selected Provider on every online command.
3. Package writes: `prepare`, `export`, `pack`, and file downloads. Resolve the exact destination and avoid `--force` unless replacement is authorized.
4. Cowork mutation: `account import`, `cowork import`, Project context `apply`, and legacy Project `apply`. Require an explicit import request, a quit Claude Desktop state, and a recoverable pre-import backup.

## Cookie handling

Authentication is supplied through `AuthProvider`; workflows receive only `ClaudeSession` request methods. Browser-profile, local-CDP, and user-created Cookie-file providers keep values inside the authentication layer.

Never:

- ask the user to paste Cookie plaintext;
- accept Cookie plaintext in an argument or environment variable;
- open, read, or summarize a Cookie file as the Agent;
- print Cookie values or an HTTP `Cookie` header;
- put Cookie values in arguments, environment variables, reports, packages, or Skill files;
- copy a live browser profile into a recovery package;
- claim that the script does not read Cookies at all.

Report only provider kind, provider state, success or failure, HTTP status when safe, and non-secret diagnostics. Do not report Cookie names or values.

## Data requirements

Do not request credentials, account binding, cloud sync, or an API key. Local Cowork workflows require none of them.

Packages contain private conversation content. Default package files to user-only permissions when supported, avoid shared temporary directories, and disclose the exact output path. Never commit real exports, packages, Cowork state, browser profiles, or downloaded user documents as test fixtures.

Use sanitized fixtures with invented identifiers and synthetic content for tests. Keep local live-test paths in `.git/info/exclude`, never in the public `.gitignore`.
