# MacBox agent instructions

Read [docs/development/sdlc-harness.md](docs/development/sdlc-harness.md) and
[docs/development/agent-quality.md](docs/development/agent-quality.md) before development work.

## Delivery rule

For authorized development work, once the required focused verification passes,
automatically commit only your own changes (no unrelated files), fetch and rebase
onto the latest `origin/main`, and re-run affected focused tests/typecheck if
needed. Then deliver by size: small changes (docs, single-file fixes, verification
scripts) are pushed non-force to `origin main`; large requirements (a new
user-visible capability, an Item, or work spanning several modules) go through a
pull request whose description and closing comment record the requirement,
approach, verification evidence, security boundaries and follow-ups in detail, and
which you may auto-merge once it is verified. See “Agent delivery” in
docs/development/sdlc-harness.md. If a push or merge is rejected, fetch/rebase/re-verify
as needed and retry; never force-push. Do not wait for “提交/合入 main” or leave completed
work uncommitted in a worktree. Report the commit hash, files, and actual evidence.

## Versions and release notes

The app version is `version` in `desktop/package.json`. The sidebar shows it and opens the
release notes bundled in `desktop/src/shared/releaseNotes.ts`. Add a line under the newest
entry there for every user-visible change. The newest entry must name the version in
`package.json` (a test enforces it): when a version is released fill in its `releasedAt`,
and when the version is bumped start a new entry at the top.

## Worktree creation rule

Every new worktree must be created from the latest remote `main`: run `git fetch origin`
and use `origin/main` as the base branch. Never create a new worktree from a stale local
`main` or another feature branch.

## Commit and PR language

Write git commit messages and PR information (title, description, and closing
comments) in Chinese or bilingual Chinese/English. Do not use English-only text.

Stop and report blockers when verification fails, conflicts cannot be resolved
safely, or a safety/privacy boundary applies. Destructive/external actions still
need authorization; cloud-drive writes require explicit per-file owner consent.
The harness and `sweep`/`review` remain read-only and never auto-commit/push/PR;
`release --execute` remains refused (manual dry-run only). Electron changes should
be installed and verified locally after merge as appropriate, with backup, without
claiming unverified results.
