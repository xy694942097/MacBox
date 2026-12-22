# MacBox lightweight SDLC harness

One local/CI entry point for the SwiftUI reference app and the in-progress Electron
(`desktop/`) app. It borrows the useful shape of ZeroOps' SDLC without copying its
Java/Plus-specific gates or heavy release pipeline. The owner's working style and
the living quality standard are recorded in `docs/development/agent-quality.md`
under "Owner working style".

## What was borrowed from ZeroOps

Read-only reference: a local ZeroOps checkout (path intentionally omitted from this repository).

| ZeroOps source | What MacBox borrows | What MacBox does not copy |
| --- | --- | --- |
| `docs/sdlc/README.md`, `WORKFLOW.md`, `GUIDELINES.md`, `TESTING.md`, `VERIFICATION.md`, `ACCEPTANCE.md`, `DEPLOYMENT.md` | Clear stage boundaries, risk-aligned cost, hard signals over prose, evidence tied to a candidate and real exit codes | L0/L1/L2 paperwork flow and ticket templates |
| `scripts/sdlc-check.py` (`--list`, `--route`, `--stage prepare/build/commit/push/deliver/review`) | Single dispatcher; target/stage selection before running commands | Java repository routing, MCode/Lion/PMD/Checkstyle rules |
| `scripts/trusted-sdlc-check.py` | Principle that a candidate must not weaken its own gate; CI runs the checked-in harness rather than ad-hoc commands | Baseline-commit checker extraction (too heavy for this repo) |
| `scripts/exit-check.py` | Local hard verification with real exit codes; keep logs/reports outside the repo | Java-specific red-line/PMD/SCA/cache checks |
| `scripts/verify.py` | Real E2E/recipe verification with artifacts kept out of the source tree | Environment provisioning and service recipes |
| `scripts/check-pr-evidence.py` | Evidence/report artifact expected for review; PR evidence link check is documented as a future extension only | PR comment automation |
| `scripts/security-check.py` | Separate security scan belongs to an opt-in lane, not every fast run | gitleaks/SCA dependency chain |
| `.githooks/pre-commit`, `.githooks/pre-push`, `scripts/install-hooks.sh` | Explicit pre-commit/push gate split; hooks are local opt-in, not silently installed | MCode-specific hook installation and Java checks |
| `manifest.yaml`, `plusboot.yaml`, `deploy/*.sh` | Release is a separate, explicit stage with a dry-run boundary and no hidden publish step | Plus/MDP deployment scripts, lanes, auth/secret handling |

ZeroOps has no `.github/workflows`; its gates live in hooks plus the trusted checker
and review evidence. MacBox adds a small GitHub Actions workflow because the repo
already uses GitHub, but keeps the same fast/heavy split and no auto-release.

## Layout

- `scripts/sdlc/harness.py` — single CLI (`preflight`, `verify`, `build`, `release`,
  `sweep`/`review`).
- `scripts/sdlc/config.json` — target markers, command mappings, heavy opt-ins, release policy.
- `scripts/sdlc/swift_smoke.swift` — harness-owned real core smoke for the Swift target.
- `scripts/sdlc/test_harness.py` — stdlib unit tests for the harness itself.
- `.github/workflows/sdlc-harness.yml` — macOS/Windows CI using the same CLI.
- Default output directory is a system temp directory; nothing is written into the
  repository by default. Reports are `report-<stage>.json`, logs are
  `logs/<target>-<step>.log`.

## Target detection and platforms

`--target auto` (default) selects every target that exists:

- **Swift**: `MacBox.xcodeproj/project.pbxproj`, `Packages/MacBoxCore/Package.swift`,
  or a root `Package.swift`. Swift is macOS-only.
- **Electron**: `desktop/package.json`. Package manager is detected from lockfiles
  (`pnpm-lock.yaml`, `yarn.lock`, `package-lock.json`; npm fallback).

If `desktop/package.json` is absent in this checkout/worktree (for example an older
branch before the Electron merge), Electron steps are reported as `skipped` with a
clear note and **not** treated as a pass. Explicitly requesting an absent/unsupported
target exits `3` (skipped). The CI workflow writes a `SKIPPED` notice to the job
summary instead of a green check pretending Electron was built.

`--platform auto|host|macos|windows|linux` must match the host for `verify`/`build`;
cross-building is refused (exit `2`). macOS CI runs Swift plus Electron when present;
Windows CI runs only Electron when present.

## Multiple worktrees / parallel agents

- **Each worktree is its own candidate.** Run the script from that worktree (its
  default `--root` is the parent of `scripts/sdlc`) or pass `--root <worktree>`.
  `preflight` prints `root`, branch, head and dirty state; reports record them too.
- **Use one `--output-dir` per worktree/run** (or the default unique temp dir) so
  concurrent worktrees do not overwrite each other's `logs/` or `report-*.json`.
  `sweep --evidence-dir` can take multiple directories; each trace/digest line
  shows `candidate=<branch>@<head> dirty=<yes|no|unknown> root=<worktree>`.
- **Evidence belongs to one candidate.** A green report from another worktree, or
  from a dirty tree, is local iteration evidence only and must not be treated as
  clean review/release evidence for a different branch. Reports without root/head
  are flagged by `sweep` as `missing-candidate-metadata`.
- **Do not merge cross-worktree source through the harness.** Electron detection is
  per `--root`; an unmerged `desktop/` in another worktree is never copied, and
  missing `desktop/package.json` still skips explicitly (not a pass).

## Agent delivery: verified work automatically reaches `main`

This is the delivery workflow for an agent's authorized development work. It is
separate from the read-only harness/review/release commands below, which never
commit, push, or create PRs themselves.

Pick the lane by size (owner decision, 2026-12-22):

- **Large requirement → pull request.** A requirement that adds a user-visible
  capability, is tracked as an Item, or spans several modules/files or sessions.
- **Small change → direct push.** Docs corrections, single-file fixes, verification
  scripts, small tweaks.

Both lanes start the same way: implement the feature or fix in the assigned
worktree, run the required focused verification, and commit **only the agent's own
changes**, excluding unrelated files. Do not wait for the owner to type “提交” or
“合入 main”, and do not leave finished work uncommitted in a worktree.

### Small change: commit, rebase, push

1. Fetch `origin/main`, rebase the commit onto the latest `origin/main`, and resolve
   conflicts conservatively. Re-run affected focused tests/typecheck when the
   rebase changes the verified code or its dependencies; report exactly what was
   run and its result.
2. Push the rebased commit non-force to `origin main`. If the push is rejected,
   fetch, rebase, re-verify as needed, and retry. Never force-push. Record the
   resulting commit hash and changed files in the delivery report.

### Large requirement: pull request, then auto-merge

1. Commit on the worktree's feature branch, fetch `origin/main`, rebase onto the
   latest `origin/main`, and re-verify when the rebase changes verified code or its
   dependencies.
2. Push the branch non-force and open a pull request with `gh pr create`. The PR is
   the durable, searchable record of the requirement: its description must be
   detailed enough that, months later, it still answers what changed, why, how it
   was verified, and what is left.

   | Section | Content |
   | --- | --- |
   | 需求 / Requirement | What the owner asked for and why; Item id if any |
   | 方案 / Approach | How it works; modules and files touched; user-visible behavior changes |
   | 验证 / Verification | Actual commands and their results; what was not or could not be verified |
   | 安全边界 / Boundaries | What stays rejected or untouched: login, signing, DRM, anti-scraping, geo, paid content, cloud-drive writes |
   | 遗留 / Follow-ups | Known limits, unverified paths, next steps |

   The commit message body carries the same why and boundaries, so the record
   survives even without the PR page.
3. **Auto-merge is allowed.** When the rebased head is verified, the PR has no
   conflicts and no unanswered review comments, the agent merges it without waiting
   for the owner. Default is squash (`gh pr merge --squash`), so each large
   requirement is one commit on `main` that references its PR number; rebase-merge
   is acceptable when the individual commits are themselves meaningful. Never
   force-push, never merge a failing or unverified PR, and never merge around a
   review comment.
4. After merging, leave one closing comment on the PR with the merge commit hash,
   the final verification actually run and its result, the local
   install/verification evidence for Electron changes, and anything left open.

Stop and report the blocker honestly if verification fails, conflicts cannot be
resolved safely, or a genuine safety/privacy boundary applies. Do not merge in
those cases. In particular, cloud-drive writes still require explicit per-file
owner consent, destructive or external actions still require authorization, and
`release --execute` remains refused (release is manual dry-run only). Never weaken
these boundaries to complete delivery.

For Electron changes, after merging through either lane, install and verify locally
as appropriate under the existing practice, backing up current runtime data first.
Report the actual installation/verification evidence and any steps that could not
be run; never claim an unverified result.

## Stages and commands

All stages accept `--root`, `--target auto|swift|electron|both`,
`--platform auto|host|macos|windows|linux`, `--output-dir <dir>`, `--json`.

### 1. `preflight` — detect only, no builds

```bash
python3 scripts/sdlc/harness.py preflight
python3 scripts/sdlc/harness.py preflight --strict
python3 scripts/sdlc/harness.py preflight --github-output /path/to/github_output
```

Prints repository/head/dirty state, detected targets, toolchain versions, heavy
opt-in status, and release policy. `--strict` exits `1` when a selected target is
not ready. `--github-output` appends `swift=true|false` and `electron=true|false`.
`auto` with no target exits `1`.

### 2. `verify` — fast by default

```bash
python3 scripts/sdlc/harness.py verify
python3 scripts/sdlc/harness.py verify --target swift --platform macos
python3 scripts/sdlc/harness.py verify --target electron --platform windows
python3 scripts/sdlc/harness.py verify --output-dir /tmp/macbox-sdlc-verify
```

Fast runs preflight automatically, then for each present selected target:

- **Swift (macOS)**
  - `static`: `swift build --package-path Packages/MacBoxCore`
  - `unit`: `swift test --package-path Packages/MacBoxCore` (live/cloud-write tests
    skip because live env flags are stripped)
  - `build`: `xcodebuild -project MacBox.xcodeproj -scheme MacBox -configuration Debug
    -destination platform=macOS -derivedDataPath build/DerivedData build`
  - `smoke`: verifies the built `MacBox.app` binary exists, then compiles the real
    `MacBoxCore` sources with `scripts/sdlc/swift_smoke.swift` and runs the real
    `MacBox/DefaultSources.json` bootstrap: decode -> multi-repo/TVBox parse ->
    supported-site classification -> `CMSRequestBuilder.categoriesURL`. No GUI,
    Keychain, or network. (Launching the GUI app directly was rejected as a fast
    smoke because `AppModel.init` blocks on Keychain authorization on macOS.)
- **Electron (host platform)**
  - `static`/`typecheck`: package script `typecheck` (or `lint` if present), with
    `tsc --noEmit` fallback.
  - `unit`: package script `test`, with `vitest run` fallback.
  - `build`: package script `build`, with `electron-vite build` fallback.
  - `smoke`: package script `smoke`/`verify:smoke`/`test:smoke` if defined; otherwise
    launches the local Electron binary with isolated `MACBOX_STATE_DIR` and
    `--user-data-dir` and verifies `desktop-state.json` bootstraps configs. Never uses real
    user state or cloud credentials.

Fast fails the run if any required core step fails; a failed build causes smoke to
be skipped instead of run. Reports/logs are written to `--output-dir`.

#### Explicit heavy opt-ins (never run by default or CI)

| Flag | Target | Real command |
| --- | --- | --- |
| `--with-ui` | Swift | `xcodebuild test` UI tests (diagnostic, no xcresult path) |
| `--with-ui --with-full-xcresult` | Swift | `scripts/run_ui_tests.sh` (full UI suite + TestEvidence xcresult export; `--with-full-xcresult` requires `--with-ui`) |
| `--with-ui` | Electron | package script `test:ui` / `test:e2e` / `ui:test` (explicitly skipped if missing) |
| `--with-real-matrix` | Swift | `python3 scripts/real_source_matrix.py` (real live source matrix) |
| `--with-real-matrix` | Electron | package script `verify:real` / `test:real` (explicitly skipped if missing) |
| `--with-cloud-write` | Swift | `swift test --filter QuarkTrailerSaveTests` with `MACBOX_RUN_LIVE_QUARK_TRAILER_TESTS=1` and `MACBOX_QUARK_TRAILER_ALLOW_NEW_SAVE=1`; additionally requires `MACBOX_SDLC_CLOUD_WRITE_CONFIRM=1` or the CLI refuses before side effects |
| `--with-cloud-write` | Electron | package script `test:cloud-write` (explicitly skipped if missing); same confirmation env required |

Environment hardening: child processes have `MACBOX_RUN_LIVE_*`,
`MACBOX_QUARK_TRAILER_ALLOW_NEW_SAVE`, and `MACBOX_RUN_KEYCHAIN_TESTS` removed by
default. Only the explicit cloud-write opt-in adds the write flags back.

```bash
# Examples only; intentionally not run by CI or by default.
python3 scripts/sdlc/harness.py verify --target swift --with-ui --with-full-xcresult
python3 scripts/sdlc/harness.py verify --target swift --with-real-matrix
MACBOX_SDLC_CLOUD_WRITE_CONFIRM=1 python3 scripts/sdlc/harness.py verify --target swift --with-cloud-write
```

### 3. `build` — compile host platform; packaging opt-in

```bash
python3 scripts/sdlc/harness.py build
python3 scripts/sdlc/harness.py build --package
```

Swift builds the Debug `MacBox.app` via `xcodebuild`; Electron runs the `build`
script. `--package` additionally runs `package:mac` (macOS) or `package:win`
(Windows) for Electron and is the only packaging opt-in. No Swift packaging script
is configured; Swift `--package` just builds.

### 4. `release` — dry-run only

```bash
python3 scripts/sdlc/harness.py release
python3 scripts/sdlc/harness.py release --dry-run
```

Prints a dry-run plan (git head/branch/dirty, target versions, `wouldDo`,
`refusedActions`, `executedActions: []`, report path) and executes nothing.
`--execute` is refused with exit `2`; pushing, tagging, publishing a GitHub Release,
and cloud-drive writes are disabled by design. Those actions, if ever automated,
must be a separate explicitly authorized workflow.

### 5. `sweep` / `review` — manual local evidence sweep

```bash
python3 scripts/sdlc/harness.py sweep \
  --evidence-dir /tmp/macbox-sdlc-verify \
  --output-dir /tmp/macbox-sweep
# `review` is an alias for the same read-only sweep
python3 scripts/sdlc/harness.py review --evidence-dir /tmp/macbox-sdlc-verify
```

Reads existing out-of-repo `report-*.json` and referenced `logs/*.log`; never runs
checks, never changes code, never commits/pushes/PRs, never sends messages or
creates schedules. It is explicitly local Harness evidence review (no external
production traces/Langfuse/Grok). Outputs a short `digest-sweep.md` and
`report-sweep.json` with the complete trace summary (bound candidate metadata per
trace), anomaly samples, at most 3 clear issues, gray areas with up to 3 concrete
evidence examples awaiting owner judgment, or `All clear` when no issue is worth
reporting. See `docs/development/agent-quality.md` for the living standard and
feedback/graduation process.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | Passed (fast steps passed; preflight/dry-run/sweep with no clear issues success) |
| `1` | Failed required step / target not ready (`--strict`) / no target for `auto` / sweep clear issues |
| `2` | Usage error or refused operation (platform mismatch, heavy-flag guard, `release --execute`, bad sweep evidence dir) |
| `3` | Skipped because the requested target is absent/unsupported, or sweep found no local evidence — **not a pass / not All clear** |

## CI behavior (`.github/workflows/sdlc-harness.yml`)

- `permissions: contents: read`; no secrets, no release, no heavy flags.
- `detect` (Ubuntu): `preflight --github-output` to set `swift`/`electron` booleans.
- `macos`: runs fast `verify --platform macos` for detected targets. If Electron is
  present, sets up Node 22 and installs `desktop/` dependencies (`npm ci` when
  `desktop/package-lock.json` exists). If Electron is absent, the harness reports it
  skipped and the job summary carries a clear "Electron not present — skipped, not a
  pass" note.
- `windows`: runs only when `electron == true`, with Node 22 + desktop dependencies,
  then `verify --target electron --platform windows`.
- `windows-notice`: runs only when `electron == false`; writes a `SKIPPED` notice to
  the job summary and does not claim Windows/Electron passed.
- Reports and logs are uploaded as artifacts from `$RUNNER_TEMP/macbox-sdlc`.

## Harness self-tests and current-main verification

```bash
python3 -m unittest scripts/sdlc/test_harness.py -v
python3 scripts/sdlc/harness.py preflight
python3 scripts/sdlc/harness.py verify --output-dir /tmp/macbox-sdlc-verify
python3 scripts/sdlc/harness.py release --dry-run
python3 scripts/sdlc/harness.py sweep --evidence-dir /tmp/macbox-sdlc-verify --output-dir /tmp/macbox-sweep
```

Current `main` (Swift-only) fast verify passed: `swift build`, `swift test`
(107 tests, 15 live/keychain skipped, 0 failures), `xcodebuild build`, and the real
core default-sources smoke. Heavy UI/real-matrix/cloud-write were not run.

## Merge notes

- Electron is present in current worktrees: `--target auto` selects both Swift and
  Electron when `desktop/package.json` exists; macOS CI installs Electron deps and
  runs Electron fast checks, and Windows CI runs Electron checks. An older checkout
  without `desktop/package.json` still skips Electron explicitly (not a pass).
- Keep workflow filenames separate from the Electron worker's `desktop-build.yml`.
- Across parallel worktrees, review each candidate's own evidence; do not reuse one
  worktree's green report for another branch (see "Multiple worktrees" above).
- The harness itself never commits, pushes, or creates PRs. That restriction covers
  its read-only inspection/review/release commands, not the agent delivery workflow:
  completed, verified development work must be committed and integrated into `main`
  as described in "Agent delivery" above.
