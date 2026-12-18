# Engineering rules

## Effect

Before writing any Effect code, read `node_modules/effect/AGENTS.md` completely and follow its links when required. For anything it does not cover, read the source in `node_modules/effect/src` rather than external documentation.

## Architecture

- AcidCat (Application Capability IDentification Category) is the application interface. A domain package, such as `packages/primes`, owns one namespace: its capabilities, machines and services, with ids that begin with the namespace. Domains are listed in `settings.acidcat` of `oxlint.config.ts`, and `packages/acidcat` is the only package that composes them; every adapter (Vue, WebMCP, the CLI, MCP, capnweb) depends on the root catalog, never on a domain implementation. Read [the AcidCat notes in the README](README.md#-built-on-acidcat) before adding a capability or an adapter.
- A capability reaches a target only when its own `audience` names it. Widen a surface by editing that one list.
- XState owns lifecycle, concurrency, replacement, retry and cancellation. Effect owns computations, expected failures, services and resources. Vue observes owner snapshots through `@effect/atom-vue` and keeps only presentation state.
- Keep capability definitions in `capabilities.ts`, `*-capability.ts` or `*.capabilities.ts`, and machines in `machine.ts`, `*-machine.ts` or `*.machine.ts`.
- Headless code never touches Vue, `window`, `document`, `fetch`, `localStorage` or other browser globals. Browser, Node and Worker capabilities arrive as Effect services implemented in `packages/browser-runtime`, `packages/node-runtime` and `packages/edge-runtime`.
- Keep one implementation of each rule, codec and formatter; callers import it rather than restating it.
- Treat storage, network, URL and file data as `unknown` and decode it with Effect Schema before it becomes application state. Mark the place that does so with a `BOUNDARY:` comment, and justify every type assertion with `SAFETY:`.
- Expected failures are typed values in Effect's error channel, encoded through the capability's own error schema.
- Rust earns its place where it is faster or better suited; expose it to TypeScript through one small typed port.

## Tooling

- Every operation is a Moon task in the `moon.yml` of the project it belongs to; the root `moon.yml` holds only repository-wide checks and `verify`. Do not add `package.json` scripts. Run `moon run <project>:<task>`; use `pnpm` directly only for dependency management.
- Every dependency is pinned exactly, once, in the `catalog` of `pnpm-workspace.yaml`; packages name `catalog:`, and overrides point at the catalog too.
- TypeScript only: no JavaScript files, no `any`, no `@ts-ignore`. Vue components use `<script setup vapor lang="ts">`.
- `oxlint` lints with Ultracite's presets plus the anti-slop and Effect rules, and `oxfmt` formats with Ultracite's settings; `vize` formats, lints and type-checks Vue. Do not introduce ESLint or Prettier. A rule is disabled only on the line it concerns, with its reason after `--`.
- `hk` checks each commit message with gommage, formatting on commit, and lint and type checks on push. Install it with `moon run app:hooks-install`, and fix what it reports instead of bypassing it.
- Commits and pull requests carry no AI attribution. `moon run app:authorship-fix -- <range>` strips it from commits that already have it.

## Evidence

Each verification layer owns one distinct seam with no overlapping proofs:

- **Domain lifecycles (`packages/<domain>/src/<name>.model.ts` + `<name>.mbt.test.ts`)**: Verify stateful XState + Effect machines and owners exhaustively with `@xstate/test/paths` through `createEffectSut` and `testModelPaths` in `features/support/effect-sut.ts` (one fresh `Scope.Closeable` per path). Keep each specification model (`setup` + `Schema.toStandardSchemaV1` + `standardSchemaValidator()`) separate from the implementation `*-machine.ts` so bugs are not copied into the model. Use controllable Effect `Deferred` dependencies to prove async interleavings, interruption, retries, `checkUnhandled` rejections, and `assertTestCoverage(coverage, { stateNodes: 1, sutComparisons: 1, transitions: 1 })`.
- **Capability contracts & audience rules (`features/<domain>/*.feature`)**: State business rules and AcidCat contracts in Gherkin over the compiled crate and real catalog; each step returns its Effect to the runner, which runs it in the scenario's Scope. Do not restate state-machine interleavings here or duplicate capability contracts in separate API MBT suites.
- **Adapter & surface boundaries (`features/adapters/*.test.ts`, `e2e/webmcp.e2e.ts`)**: Keep one focused `testEffect` or Playwright smoke proof per external transport/protocol (built CLI binary, Worker `/mcp` HTTP, browser WebMCP `document.modelContext`).
- **Browser UI lifecycles (`e2e/<name>.model.ts` + `<name>.mbt.e2e.ts`)**: Drive interactive page workflows against `alchemy dev` with `createPlaywrightSut()` (`@xstate/test/playwright`) and `cover.requirements` (`maxPaths` bounded, `testInfo` attached, clean `reset` per path), covering real capnweb `/rpc` responses, browser storage across reload, mocked RPC failures/superseding, and page/HTTP oracles — without duplicating exhaustive edge walks already proved in the domain suite.
- Plain tests use `testEffect`. Never run an Effect or build a runtime by hand in evidence.
- Evidence fails only for a reason a change controls: no wall-clock budgets, no retries, no widened expectations to reach green. A deadline is a hang guard far above healthy latency, never a pace.
- Report a failing command with its exact invocation, exit code and output before drawing a conclusion.

## Working in the repository

- Use Git to inspect every change: `git status` before editing and `git diff` afterwards. Preserve unrelated work and never run destructive Git commands.
- A dev server you start takes an unused port. Leave every server you did not start alone.
- Keep secrets, account IDs and personal data out of the repository; Alchemy reads the account from its own profile (`pnpm exec alchemy profile`). `moon run api:dev` runs locally with no account. Deploying a stage creates a live Worker, so it is a separate, deliberate decision.

## Branches and pull requests

- Never work directly on `main`. Every change reaches `main` through a pull request, merged with a squash merge; the pull request title becomes the commit on `main`, so it follows the commit style of the history.
- Each issue or task gets its own branch and its own worktree in `.worktrees/<branch>`. Create it from an up-to-date `main` with `git worktree add .worktrees/<branch> -b <branch> main`, run `pnpm install` in it, and do all the work there, with that worktree as the working directory. The main checkout stays on `main`, as you found it; scratch files and logs go under the worktree's `.artifacts/`.
- When you start a subagent, tell it which branch and worktree it uses: yours, or a new one that you name. The subagent does not choose.
- Push the branch and open the pull request before the first handoff, with `gh pr create --base main --head <branch>`. Its body says `Closes #<number>` for each issue it fixes and `Refs #<number>` for one it only advances, and states the evidence: the commands that ran and their result. A task has one pull request, or one stack of them.
- Use `gh stack` when the work splits into layers a reviewer can read one at a time, and always when it is too large for one pull request: one branch and one pull request for each layer, in the task's worktree. [`.agents/skills/gh-stack/SKILL.md`](.agents/skills/gh-stack/SKILL.md) covers the commands; it is upstream's skill from `github/gh-stack` v0.2.1, kept byte-identical.
- Every handoff gives the clickable URL of the task's pull request, or of each one in its stack, copied from `gh pr view --json url` or `gh stack view`.
- A human reviews each pull request. Merge only after the human accepts the work, or when the human's current message explicitly says to merge without review, with `gh pr merge <number> --squash` or `gh stack merge --squash`.
- Each session owns its branch until it merges: it keeps it rebased on `main`, resolves its conflicts and makes `moon run app:verify` pass. Never push to, rebase or merge a branch that another session owns, and never weaken a check to make it pass.
- After the merge, bring the main checkout up to date with `git -C <repository root> pull --ff-only origin main`, and remove the worktree with `git worktree remove .worktrees/<branch>`. When the pull refuses, stop and tell the user rather than resetting, stashing or merging.
