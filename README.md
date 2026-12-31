# pi-seatbelt-sandbox

macOS-only Pi extension that runs `bash` (agent and user `!`) through `sandbox-exec` and blocks built-in file tools from paths outside a configured policy.

## Install as a Pi package

```bash
pi install npm:pi-seatbelt-sandbox
# or directly from GitHub:
pi install git:github.com/thaodangspace/pi-seatbelt-sandbox
```

For a one-off local run from this checkout:

```bash
pi -e ./index.ts
# or disable explicitly
pi -e ./index.ts --no-seatbelt
```

Configuration is layered as defaults → trusted global policy → project restrictions:

- `~/.pi/agent/extensions/seatbelt.json`
- `<workspace>/.pi/seatbelt.json`

The global configuration defines the maximum privileges for the session. Project-local configuration may only narrow that policy: it cannot disable an enabled sandbox or fail-closed behavior, widen network access, add readable/writable roots outside the global allowance, or remove global deny rules. Project deny rules are added to the global deny rules. Any attempted widening is an explicit configuration error and the session fails closed. Explicit user actions such as `--no-seatbelt` and `/seatbelt off` remain separate from repository-controlled configuration.

Example:

```json
{
  "enabled": true,
  "failClosed": true,
  "readable": ["${WORKSPACE}", "/bin", "/usr", "/System", "/Library", "/Applications/Xcode.app", "/Applications/Xcode-beta.app", "/etc", "/private/etc", "/dev/null", "/dev/urandom"],
  "writable": ["${WORKSPACE}", "${TMPDIR}"],
  "denyRead": ["${HOME}/.ssh", "${HOME}/.aws"],
  "denyWrite": ["${WORKSPACE}/.git/hooks", "${WORKSPACE}/.env"],
  "environment": {
    "mode": "filtered",
    "deny": ["AWS_SECRET_ACCESS_KEY", "GITHUB_TOKEN", "NPM_TOKEN"]
  },
  "network": { "mode": "localhost" }
}
```

Variables supported in path lists: `${WORKSPACE}`, `${HOME}`, `${TMPDIR}`. Unknown variables are config errors. Existing configuration files are validated before merging: unreadable files, invalid JSON, unknown keys, invalid nested objects, and unsupported values are configuration errors that put the session into fail-closed mode; the UI reports the source filename.

Tool parameter schemas use `typebox` (`import { Type } from "typebox"`). Pi pins `typebox@1.3.27`, supplies it to extensions as a host module, and does not re-export `Type` from its own entry point, so this package declares it in `peerDependencies` with a `*` range (never in `dependencies`, which would install a second copy and bypass Pi's module mapping) and in `devDependencies` for local typechecking and tests.

Path semantics:

- Non-glob paths are treated as subpath roots.
- Globs using `*`, `?`, and `**` are honored exactly by the in-process file-tool policy. For example, `src/**/*.ts` allows matching TypeScript files but does not allow `src/other.txt`. Square brackets are literal path characters, not glob syntax.
- Seatbelt itself does not understand globs; glob paths are omitted from the OS profile. Use non-glob readable/writable roots for OS-enforced bash access, and globs mainly to narrow or deny built-in file-tool access.
- `read`, `write`, and `edit` require `path`. When `ls`, `find`, or `grep` omits `path`, the guard checks the current working directory against the read policy. All six tools reject explicit paths that are blank or not strings.
- Write paths containing symbolic links are also rejected, except canonical platform aliases needed to reach a configured root (for example, macOS `/var` → `/private/var`). This is a preflight check and cannot eliminate races with later filesystem changes.

## Commands

- `/seatbelt` — show current session state and policy (the status line appends ` +N grants` while grants apply)
- `/seatbelt network none|localhost|all` — change network mode for this session
- `/seatbelt allow-read <path>` — add a session-only readable root
- `/seatbelt allow-write <path>` — add a session-only writable root
- `/seatbelt grants` — list persisted grants for this project, plus session-only grants marked `(session)`
- `/seatbelt revoke <id>` — revoke one persisted grant, then re-apply the policy
- `/seatbelt revoke all` — revoke every persisted grant for this project
- `/seatbelt grants reset` — delete this project's grant file after a confirmation prompt
- `/seatbelt off` — disable for this session (`failClosed:true` refuses bash)

## Access requests and per-project grants

The agent can ask for extra access instead of stopping at a policy block. It calls the `seatbelt_request_access` tool with:

- `kind`: `read`, `write`, or `network`.
- `path`: required for `read` and `write` and rejected for `network`. It must be an absolute path that exists; globs are refused.
- `mode`: `localhost` or `all`, required for `network` and rejected for the other kinds.
- `reason`: 1 to 500 characters, shown to the user quoted and sanitized.

The user decides in the terminal: `Allow for this session`, `Allow and remember for this project`, or `Deny`. Dismissing the dialog counts as a deny. A deny is final for that target for the session: the agent is not prompted again for it and gets the deny result immediately, and at most 5 request dialogs are shown per session. A `write` grant includes read access to the same subtree. `Allow and remember for this project` writes the grant to the per-project store, so a later session in the same project starts with it. The tool does not prompt when there is no interactive UI (print or JSON mode) or when the sandbox is not active; it returns a result that names the equivalent user command (`/seatbelt allow-read`, `/seatbelt allow-write`, or `/seatbelt network`).

Grant file: `<agentDir>/extensions/seatbelt-grants/<sha256 of the canonical project root>.json`, where `<agentDir>` is `~/.pi/agent` unless `PI_CODING_AGENT_DIR` overrides it. The directory is created with mode `0700` and the file with mode `0600`; a write goes to a temporary file in the same directory and is then renamed into place. Network grants expire 7 days after they are created and path grants do not expire; expired grants are pruned when the store is loaded and again before every write.

### Composition order

The effective policy is composed in this order:

1. Built-in defaults.
2. The trusted global configuration file, which is the ceiling for repository content.
3. Persisted grants for this project. These are explicit user approvals, so they may widen beyond the global allowance.
4. The project `.pi/seatbelt.json` file, which stays restriction-only against the global allowance: its `readable` and `writable` lists replace the granted lists for this project, and its deny lists are added to the earlier ones.
5. Session-only changes: `/seatbelt allow-read`, `/seatbelt allow-write`, and `/seatbelt network`.
6. The grant-store deny paths.

Deny rules always win over grants: no grant can re-allow a `denyRead` or `denyWrite` path. While grants apply, the status line carries the count, for example `🔒 seatbelt: net=localhost +2 grants`.

### Grant store protection

The grant store directory is added to both `denyRead` and `denyWrite` before the policy and the Seatbelt profile are built, so neither sandboxed bash nor the built-in file tools can read, create, or replace a grant file. A store that is corrupt, carries an unknown version, or belongs to another project applies no grants and is never rewritten; a store directory that ends up inside the workspace is ignored with one warning. `/seatbelt grants reset` deletes this project's store file after a confirmation prompt and is the recovery path for a store the extension will not write.

### Threat model

Consent comes only from the terminal dialog: no tool parameter, environment variable, or configuration key can grant access, so a compromised agent cannot grant itself access. A path grant is refused for globs, `/`, `$HOME`, the agent directory and its own configuration and trust files, the grant store, the project `.pi` directory, and any deny-listed path. The only controls on a remembered grant are `/seatbelt revoke <id>`, `/seatbelt revoke all`, `/seatbelt grants reset`, and the 7-day network expiry.

## Security model / known limitations

Sandboxed subprocesses can read environment variables inherited from the Pi process. Filesystem deny rules do not hide secrets already present in environment variables. Until environment filtering is enabled, avoid launching Pi with unnecessary credentials in its environment.

Configure `environment.mode` as `inherit` (the default, preserving current behavior) or `filtered`. In filtered mode, variables named by `environment.deny` are removed before sandboxed bash is spawned. Names are matched exactly; shell-style wildcards are not supported. Filtering copies the environment and does not mutate Pi's parent environment. Variables not denied, including `PATH`, `HOME`, `TMPDIR`, `TERM`, `LANG`, `LC_*`, and `SHELL`, remain available for normal developer commands. The `/seatbelt` status command reports the mode and denied-name count, never values.

Environment inheritance is a separate security surface from filesystem and network access: a sandboxed process can read its own inherited environment even when Seatbelt blocks the corresponding secret files. Filtering is opt-in in this release, so `inherit` remains the default for compatibility.

Global config is the trusted policy ceiling. Project-local `.pi/seatbelt.json` is a restriction-only layer; widening attempts are rejected and fail closed. Review project configuration as untrusted input even though it cannot weaken the global policy. Explicit user actions are required to widen or disable the sandbox.

The runtime is bound to the workspace cwd captured at session start. Config, policy, and the Seatbelt profile are built from that workspace. While Seatbelt is enabled, bash from a later cwd outside that workspace is refused instead of running with a mismatched policy. Start or reload a session from another workspace to use that workspace's policy.

Layer A (`bash` and user `!`) is OS-enforced by macOS Seatbelt. The extension invokes the trusted `/usr/bin/sandbox-exec` directly, so `PATH` cannot shadow the Seatbelt launcher. Layer B (`read`/`write`/`edit`/`grep`/`find`/`ls`) is advisory and runs inside Pi's trusted Node process; it prevents the agent from asking built-in file tools for forbidden paths, but it is not an OS boundary.

The profile grants `(allow ipc-posix-sem)` so that Python's `multiprocessing.Lock()` and `concurrent.futures.ProcessPoolExecutor` work: `multiprocessing.SemLock` calls `sem_open()`, which `(deny default)` otherwise refuses with `PermissionError: [Errno 1]`. POSIX semaphores are kernel IPC only — they grant no filesystem, network, or process-inspection access. The grant stays narrow on purpose: shared memory (`ipc-posix-shm`, used by `multiprocessing.shared_memory` and by PyTorch/libomp runtime registration) and System V semaphores (`ipc-sysv-sem`, used by lmdb and Angular's persistent build cache) remain denied, so those workloads still fail with `Operation not permitted` or `SIGABRT`. Run them outside the sandbox or open an issue with a reproduction.

Pi extension code is unsandboxed and runs with full user privileges. This extension does not automatically sandbox arbitrary extension code, MCP tools, or custom tools unless they explicitly route execution through this extension's sandboxed bash operations and/or implement equivalent path checks.

While active, the extension publishes its private profile path as `PI_SEATBELT_PROFILE` and the versioned marker `PI_SEATBELT_PROFILE_SCOPE=tool-subprocess-v1` in the Pi process environment. This profile is tied to the current interactive session/workspace and is intended only for tool subprocesses; it is not a portable whole-Pi or global scheduler policy. Global schedulers must create independent run-specific policies. The extension removes only values still owned by that profile instance before disposal; consumers must fail closed if the path or scope marker is absent or unreadable. The generated policy adds a final internal write deny for its exact profile directory, so a sandboxed subprocess cannot replace the reusable profile even when temporary storage is otherwise writable.

`localhost` network mode uses Seatbelt loopback rules. Integration tests pass on macOS 26.3.1 (build 25D771280a): loopback succeeds and public egress is blocked.

## Testing and release

Useful local checks:

```bash
npm run typecheck
npm run test:unit
npm run test:integration  # macOS + sandbox-exec only
npm pack --dry-run
```

See `RELEASE.md` for the publish checklist. Publishing is automated: the
`Release` workflow publishes to npm when `package.json` on `main` carries a
version that is not on the registry yet, so a `release: vX.Y.Z` pull request is
the release switch. Run the workflow manually with `dry_run` to rehearse it.
