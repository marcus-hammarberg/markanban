# Agent instructions — Markanban

Markanban turns a folder of markdown files into a live kanban board; every change is saved back to the files. `SPEC.md` is the source of truth for behaviour: read the relevant section before changing a feature, and update it in the same change. `README.md` is the user guide; keep it in step with user-visible changes.

## Principles

- **The folder is the database.** Everything Markanban knows is in the board folder as plain files: cards, lanes, attachments, config, history. It runs locally and adds a kanban view and light editing; no hosted version, no accounts, no state of its own. Only personal view preferences (theme, collapsed lanes) live in the browser. Test every idea with: does Markanban have to remember anything outside the folder? If yes, it doesn't belong (see "Out of scope" and the rejected browser build in SPEC.md).
- **Files are the truth.** The user may hand-edit any card at any time. Every write re-reads the file and makes a targeted change (one field, one appended line). Preserve front-matter comments, key order, unknown fields and line endings (CRLF stays CRLF). Never rewrite the user's body text except for an explicit body edit.
- **Dumb client.** Rules and decisions (column order, type colors, validation) live on the server in tested code, and `/api/board` returns the results. The browser in `public/` only displays and sends user actions. The one exception is the filter row, which is client-side by design (see SPEC.md).
- **Config problems never break the board.** Skip the broken part, fall back to the default, return a warning naming the valid values (see `parseConfig` in `src/board.ts`).
- **One storage seam.** Only `src/storage.ts` touches the filesystem, so the file rules live in one tested place.
- **Lightweight.** Runtime dependency is `yaml`, nothing else. Reach for Node built-ins and native browser features (drag & drop, `<dialog>`, CSS) first; the frontend stays plain HTML/CSS/JS, no framework or bundler.
- **Theme tokens only.** Components use CSS custom properties, never raw colors. A theme file under `public/themes/` redefines the tokens (including every `--type-<color>`) and may override any rule.
- **Secure by default.** Keep the 127.0.0.1 bind, the Host-header check (DNS rebinding), the `application/json` requirement on writes and the `X-Markanban` header on uploads (CSRF), `nosniff` + `CSP: sandbox` on served attachments, and path validation in `storage.ts`.
- **Lint-clean markdown.** Headings Markanban writes (`## Comments`, `### <comment>`, `## Changelog`) get blank lines around them (markdownlint MD022).

## Workflow

- New features are designed into `SPEC.md` first. A "Proposed" section is a plan, not a task: build it only when the user asks.
- Test-first, red before green: see Testing below. Every rule that can lose or corrupt user data gets a test.
- Trunk-based: changes are committed straight to `main`. `npm run check` (lint, type check of `src/` including tests via `tsconfig.check.json`, tests) must pass before pushing (`npm test` runs lint and the type check first via `pretest`; for a fast loop run one file with `node --test`); the pre-push hook in `.githooks/` runs it, and the pre-commit hook there bumps the patch version on every commit to `main` (enable both once per clone: `git config core.hooksPath .githooks`). The Check workflow runs it again on every push to `main` on Linux, macOS and Windows, Node 22.18 and 24, then smoke-tests the built `dist/` (what `npx` runs). Dependabot proposes weekly npm and action updates.
- `npm run lint` is part of that: Biome for `src/` and `public/` (lint only, the formatter is off), markdownlint for the repo's `.md` files, and fallow for unused code (files, exports, dependencies) and duplication (config in `biome.json`, `.markdownlint-cli2.jsonc` and `.fallowrc.jsonc`). Export only what another module imports. `npx fallow health` reports complexity hotspots; it is advice, not a gate. Fix findings; silence one only with a `biome-ignore` comment that says why.
- Check UI changes in a real browser against a scratch board folder, both light and dark theme. Leave the user's own board files as you found them.
- The README screenshots in `docs/screenshots/` come from the demo board: after a visible UI change, retake them with `npm run screenshots` (Playwright's Chromium) and look at them before committing.
- Commit only when the user asks.

## Testing

Every change lands with the test that goes red without it (`node:test`; one file: `node --test src/card.test.ts`). Pick the level by what can break:

- **Unit** (`src/<module>.test.ts`): card parsing and targeted writes, config, column order, Replay and Stats maths. For file rules, assert the exact output text, including line endings, BOM, comments and blank lines.
- **HTTP** (`src/server.test.ts`, via `createServer` on a temp folder): every endpoint's status codes, error paths included, and the file on disk afterwards. Security rules (Host, content type, `X-Markanban`, path checks) get a refused case and an allowed case.
- **CLI** (`src/cli.test.ts`): spawns `src/cli.ts` with `--no-open`; flags, exit codes, messages, `--export`.
- **Stats**: `src/stats.golden.json` holds cards and expected results worked out by hand from SPEC.md, each with its derivation. Change an expected value only with a new hand derivation; a mismatch means the code or the SPEC is wrong, never the golden file by default.
- **End-to-end** (`e2e/*.spec.ts`, Playwright, `npm run test:e2e`; first time `npx playwright install chromium`): user flows in a real browser against a fresh temp board, asserting the page and the file on disk. Any console error fails the test (allow an expected one with `allowConsole`). Not part of `npm run check`; CI runs it in its own job. A UI change gets an e2e test; keep logic out of `app.js` where the server can own it (dumb client).

A new SPEC rule gets its test in the same change. `node --test --experimental-test-coverage "src/**/*.test.ts"` shows untested lines; it finds gaps, it doesn't prove behaviour.

**Delegating.** Hand well-specified tests and fixes to the `test-and-fix` subagent (`.claude/agents/`, cheaper model): give it file:line, inputs → expected, and the files it owns. Parallel agents get disjoint files. Read their diffs before committing; design decisions and SPEC changes stay with the main agent and the user.

## Gotchas

- Source runs directly on Node ≥ 22.18 (type stripping): relative imports use the `.ts` extension, and only erasable TypeScript is allowed (no enums, namespaces or constructor parameter properties). `tsc` rewrites imports to `.js` for `dist/`.
- `dist/` is not committed. The `prepare` script builds it, both for `npm publish` (the package on npm ships `dist/`) and for `npx github:marcus-hammarberg/markanban`.
- Versions: every commit on `main` bumps the patch version (pre-commit hook). For a minor or major release, run `npm version minor --no-git-tag-version` before committing and the hook leaves it. Releasing is a manual `npm publish` (`prepublishOnly` runs `npm run check` first); tag the published commit with `git tag v<version>`.
- `storage.write` replaces the file (temp + rename), which resets its birthtime and mode. Anything that depends on the old file's identity must be kept in the file's content (see `Change.created`).
- `String.replace` with a string replacement expands `$&`/`$1`; pass a function when the text is user input.
- `createServer` must close its folder watcher on `server.close()`, otherwise the test process never exits.
- `fetch()` silently drops a custom `Host` header; use `node:http` to test the Host check.
- The `h()` helper in `public/app.js` skips only `null`/`false` children, so `0 && …` renders a literal `0`. Use `count > 0 && …`.
