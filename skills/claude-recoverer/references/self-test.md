# Self-test and Skill reachability

Use the sandbox self-test for routine verification. It does not access the network or modify real Cowork state.

```bash
node "$CLI" --version --json
node "$CLI" doctor --workflow all --json
node "$CLI" self-test --mode sandbox --json
```

Require `status: ok`, `isolated: true`, `networkAccessed: false`, `coworkStateChanged: false`, `cleanupVerified: true`, and every check `ok: true`.

The sandbox builds a synthetic Cowork Project, exports and validates a data-only package, imports it into an isolated target, verifies Space metadata, Memory, uploads, outputs, working files, idempotence, re-export, second-target migration, and conflict rollback. It also verifies the built-in ZIP implementation, authentication-discovery privacy, the ClaudeSession domain boundary, and cross-platform Cowork path candidates. Repository tests additionally copy the Skill to a temporary directory and run it with a restricted `PATH`, proving the launcher does not depend on the repository or a global CLI.

Do not run or simulate a real-Cowork canary. Live canary support remains unimplemented and must return `unsupported` until it has an exact cleanup journal, byte-for-byte rollback, explicit confirmation flag, and pre/post-state equality verification.
