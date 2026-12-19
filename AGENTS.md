# StageSheet — agent notes

Tauri v2 + vanilla TypeScript/Vite (`src/`) + Rust (`src-tauri/`). This is
**not** a Next.js project: never load Next.js skills or reviewers here, even
if a global agent config assumes otherwise.

The data contract lives in `SKILL.md`; feature specs and the development plan
live in `docs/plans/`; the backlog lives in GitHub issues (mapped in
`docs/status.md`). Product constraints: `PRODUCT.md`. Visual system:
`DESIGN.md`.

Keep changes small, reviewed, and safe.

## Read first (by task)

Always read the `SKILL.md` hard rules. Then only the relevant sections —
do not load the whole contract for unrelated work:

- Models/serde/types → `SKILL.md` "Data contract" (`models.rs`, `types.ts`)
- Storage/IPC/backup/capabilities → "Storage", "IPC surface",
  "Backup / restore" (`storage.rs`, `commands.rs`, `capabilities/`)
- Sheet/print/export → "Sheet markup and CSS", "Export"
  (`sheet.ts`, `pages.ts`, `exporter.ts`, `print.css`)
- UI/copy/product calls → `PRODUCT.md`, `DESIGN.md`
- Feature work → its spec in `docs/plans/upcoming-features.md` and its
  linked GitHub issue

Specs extend the contract, never fork it. Plans and `docs/status.md` are
updated in the same commit as the change they describe.

## Common traps (learned in review — check before designing)

- `allow_unfiled` is a UX-convention trust used by exactly three paths:
  backup restore, artist-deletion reference-nulling, stored-unfiled reorder.
- Blob URLs never reach the export raster; export uses `storedLogoDataUrl()`.
- `<colgroup>` is the only column-width source; `SheetOptions` uses a
  container-level `#[serde(default)]` — never field-level bool defaults.
- Artist logo width/alignment are render-dead: the file resolves
  own → artist → none, geometry always comes from `setlist.logo`.
- Logos render only via `<img src>` (never inline SVG); the sheet is
  black-on-white A4 and never prints an artist name.
- Backup schema bumps only when per-record normalizers cannot absorb a
  shape change; restore stays frontend-only through `save_*` commands.

## Workflow

- **Every change lands through a pull request, never a direct push to
  `main`.** Create a topic branch (e.g. `feat/library-foo`,
  `fix/storage-bar`), run all Gates locally, commit, push the branch, and
  open a PR with a Conventional Commit title (`gh pr create`). Then enable
  squash auto-merge (`gh pr merge --auto --squash`); the `Auto-merge`
  workflow also enables it for same-repo PRs, and the required
  `Frontend build + Rust tests` CI check (build + typecheck + Vitest +
  Playwright + `cargo test`) must pass before GitHub merges. Remote topic
  branches are deleted on merge by the repository setting. Do not merge
  red checks or bypass branch protection; direct `main` pushes are
  break-glass only and must be recorded in the issue/PR.
- Start from the linked GitHub issue when one exists. Reference files and
  section names in issues/commits, never line numbers (they drift).
- Single-file trivial/docs edits: in-session. Otherwise split work into
  small slices (one feature, behavior, or fix per run) and delegate each
  slice to a fresh, low-context `subagent`: give it only the task and
  acceptance criteria, relevant files/interfaces and `SKILL.md` sections,
  naming rules, and the Gates commands — never the full conversation
  (focused, not incomplete). The implementer writes code, runs the Gates,
  and reports its diff; it never commits, pushes, or changes git state.
  The parent integrates and triages disagreements (`SKILL.md`/Gates wins).
- Reviews after Gates pass, tiered to the change surface:
  - CSS/visual/copy only → 1 reviewer (UX/UI)
  - Frontend logic → UX/UI + frontend developer
  - Rust/IPC/storage, `fs`/CSP/serde, or sheet/print/export → full round,
    up to five `general` reviewers: UX/UI designer (dialogs, focus, 44px
    targets, status announcements), frontend developer, Rust/Tauri backend
    developer, software architect (contract/scope, plan coherence),
    end-user (landing/scope/print/paper path)
  Parent may trim roles with a logged reason. Skip reviews for
  docs-only/trivial changes. Reviewers are independent of the implementer:
  nobody reviews their own work.
  Automated external PR review (issue #33, decided 2026-12-19): none
  adopted — the tiered agent reviews above plus the required CI check are
  the enforcement (branch protection already requires the check and a PR).
  Revisit if collaborators or bots gain write access; then also require
  review/CODEOWNERS for `.github/workflows/**` (see SKILL.md Delivery).
- Fix every blocker and major finding, then re-run only the affected
  reviewers; minor findings may be deferred only with a written reason.
  Stop when no blocker/major remains (or all remaining are waived with
  reason). Commit only when reviews are clean and the Gates pass (and, per
  "Commits" below, only when the user asks). Record
  `Reviewed YYYY-MM-DD: <agents>, <fixes applied/waived>` under the spec's
  `### Shipped notes` (or the development-plan status log when there is no
  spec section).
- Review output, kept short: verdict (approve / changes required),
  findings by severity (blocker / major / minor), and file + section/symbol
  references. Line numbers are fine here (ephemeral, diff-anchored) —
  unlike durable issues/commits, which reference sections, not lines.

## Review focus

Apply the lens matching the change; full rounds cover all three:

- **Security:** `fs` capability stays scoped to `$APPDATA/stagesheet/**`,
  CSP unchanged, no shell/network, no secrets in repo or logs; logo imports
  content-sniffed with plain file names (no traversal), SVGs only via
  `<img>`; `allow_unfiled` never beyond its three paths; untrusted
  backup/logo input validated per-record; dependency and Action
  supply-chain risk noted.
- **Quality:** types and boundaries, duplication, readability; names short,
  precise, behavior-focused, following existing patterns (`resolve*`,
  `build*`, `render*`, `format*`); new behavior covered by Rust tests and,
  where practical, Vitest/Playwright coverage (desktop/paper QA stays
  manual); no dead code, debug logs, or commented-out code; docs synced in
  the same commit.
- **Correctness:** `SKILL.md` contract (serde defaults/legacy load,
  save-only validation bounds); Rust-computed durations including break
  seconds; artist identity (dangling/unfiled resolution, scope membership);
  lock and guard races (export capture, backup vs scope switch, propagation
  freshness re-reads); sheet/print/export fidelity (`<colgroup>` widths,
  frame counts vs PDF pages, logo chain + grayscale, row-safe page breaks);
  dirty/draft/focus recovery; backup/restore and migration round trips.

## Gates

- `npm run build` (TypeScript strict + Vite) must pass.
- `npm test` must pass: Vitest unit tests and Playwright Chromium E2E against
  the production frontend (degraded no-backend smoke + an in-memory Tauri IPC
  fake for feature flows). Install the browser once with
  `npx playwright install chromium`.
- `npm run test:rust` from the root (or `cargo test` in `src-tauri`) must
  pass; the full app crate needs the `webkit2gtk-4.1` system libraries to
  compile, but the Tauri-free core tests (`cargo test -p stagesheet-core`
  in `src-tauri`) do not (prerequisites in `README.md`).
- Frontend-only iteration can run in a browser via `npm run dev` (the app
  runs degraded without the Tauri backend).
- CI (`.github/workflows/ci.yml`) runs the Gates on every push to `main`
  and every pull request (`Frontend build + Rust tests` required check).
  PR CI is the merge gate; merges via `GITHUB_TOKEN` may not trigger the
  post-merge push run. Optional local enforcement: `.githooks/pre-push`
  runs both gates before pushing (skips markdown-only local ranges); enable
  per `README.md`.
- Never widen the frontend `fs` capability or the CSP for a feature; use
  dialog-scoped access and export-only data flows instead.

## Done checklist

- Gates green; specs, `docs/status.md`, and the issue mapping updated in
  the same commit as the change they describe.
- Review note and waived items logged when a review round ran.
- `git diff --staged` reviewed before committing.

## Commits

- Commit only when the user asks; otherwise leave changes uncommitted and
  report the files touched. When asked to commit/push, push a topic branch
  and open a PR with auto-merge per "Workflow" above — do not push directly
  to `main`.
- Conventional Commits with a scope — types: `feat`, `fix`, `docs`,
  `chore`; scopes: `plans`, `release`, `ci`, `sheet`, `print`, `export`,
  `library`, `artists`, `setlists`, `backup`, `logo`, `workspace`,
  `layout`. One logical change per commit.
- Release version bumps touch `package.json`, `src-tauri/tauri.conf.json`,
  `src-tauri/Cargo.toml`, and `src-tauri/crates/stagesheet-core/Cargo.toml`
  together.
