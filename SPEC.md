# Markanban — v1 Spec

Your markdown files as a kanban board: each file is a card, and every change is saved back to the file. Point it at a folder and you're done.

```sh
npx markanban [folder]     # folder defaults to .
```

## Principles

- **The folder is the database.** Everything Markanban knows is in the board folder as plain files a person can read and edit: cards, lanes, attachments, config, history. Markanban runs locally and adds a kanban view and light editing on top. Nothing else: no hosted version, no accounts, no state of its own. The one exception is personal view preferences (theme, collapsed lanes), kept in the browser.
- **Zero setup.** Any folder of `.md` files is a valid board. Nothing is required.
- **Files are the truth.** The tool never holds state the files don't. Hand-editing a card is always allowed.
- **Lightweight.** One runtime dependency (`yaml`). Everything else is Node 22+ built-ins.
- **One storage module.** UI talks to an HTTP API only; all file access goes through `storage.ts`, so the file rules are in one tested place.
- **Dumb client.** All rules and decisions (column order, type colors, validation) live on the server in tested code; `/api/board` returns the results and the browser only displays them.
- **Config problems never break the board.** Skip only the broken part, fall back to the default, and show a clear warning in the UI that names the valid values. Unparseable `.markanban.yml` is a warning too, never silently ignored.

## Cards

A card is any `*.md` file directly in the board folder, or directly in a lane folder (see Swimlanes).

- Excluded: `README.md`, hidden files (`.*`), and folders: a folder named after a card holds its attachments (see Attachments), any other folder is a lane.
- A card is identified by its path relative to the board folder: `fix-bug.md`, or `frontend/fix-bug.md` in a lane.
- Files without front-matter are still cards.
- Sync-conflict copies (`name (1).md`, `name (conflicted copy).md`, etc.) are shown as normal cards with a ⚠️ "possible sync conflict" badge. No auto-merge.

### Example

```markdown
---
status: doing
type: bug
assignee: marcus
tags: ui, auth
created: 2026-11-16T14:03:12Z
priority: high
---
# Fix login bug

Users get logged out after 5 minutes.

## Changelog

- 2026-11-16T14:03:12Z marcus status: todo → doing
- 2026-11-16T15:20:00Z marcus assignee: (none) → marcus
- 2026-11-16T15:22:41Z marcus body: edited
```

### Fields (all optional)

| Field | Meaning |
| --- | --- |
| `heading` | Card title. Fallback chain: `heading` → first `# H1` in body → filename (`fix-login-bug.md` → "fix login bug"). |
| `status` | Column. Missing → "No status" column (renamable via config). |
| `type` | Free text. |
| `assignee` | Free text. |
| `tags` | Comma string (`ui, auth`) or YAML list (`[ui, auth]`). Read both; write back in the form already used; new cards use comma string. |
| `created` | ISO UTC timestamp. Written when the card is created via the UI. Missing → display file birthtime; the first write Markanban makes to such a card (edit, move or reorder) stamps that birthtime here, because the atomic write replaces the file and would reset it. Never logged. |
| `archived` | ISO UTC timestamp. Present = archived, absent = active. |
| `rank` | Number: the card's position in its column (lower = higher up = more important). Managed by the board, hidden on the card, never logged. See Card order. |

- **No `changed` field.** "Last changed" is displayed from file mtime.
- **Unknown fields** (e.g. `priority`, `due`) are preserved untouched and shown as read-only `key: value` chips. Front-matter edits are byte-for-byte: Markanban changes only the line(s) of the key it sets (a one-line value keeps its key spacing and inline `# comment`), adds new keys as the last line and removes a cleared key's lines; every other line, comment and key order stays exactly as written.

### New cards (via UI)

- Filename = slug of the heading (`Fix login bug` → `fix-login-bug.md`), `-2`, `-3`… on collision.
- Filename never changes afterwards, even if the heading does.
- A heading is a single line; the API refuses line breaks (they could forge `## Changelog`).
- Heading is written as a `# H1` in the body (not front-matter). `created` is set, and the changelog starts with `card: created`.

## Changelog

The last section of the file, `## Changelog`, is a list. Newest last, append-only. Markanban-written headings (`## Comments`, `### <comment>`, `## Changelog`) always have a blank line after them (markdownlint MD022); older files are upgraded on the next write to those sections.

```text
- <ISO 8601 UTC timestamp> <who> <field>: <from> → <to>
```

- `(none)` = empty value.
- Body edits log a single line: `<ts> <who> body: edited` (no diff).
- Creating a card in the UI logs `<ts> <who> card: created` as the first line.
- Only changes made through the UI are logged. External edits are accepted silently.
- The section is hidden from the card body and shown in a "History" view instead.

**Who** = `--user` flag → `MARKANBAN_USER` env var → OS username (`os.userInfo()`). No login.

## Board / columns

Columns = distinct `status` values across **active** (non-archived) cards.

Order:

1. `columns` in `.markanban.yml`, if present
2. then the common order: `backlog, todo, ready, doing, in progress, review, done` (case-insensitive)
3. then the remaining statuses alphabetically

- A column emptied by a board action (moving or archiving its last card) stays: the server saves the current column order to `.markanban.yml` first. Columns known only from card statuses, emptied by an outside edit, still disappear unless listed in `.markanban.yml`.
- The user can reorder columns by drag → writes `.markanban.yml`.
- A "+ column" input allows moving a card to a new status.

### `.markanban.yml`

Lives in the board folder. Created lazily: on the first column reorder or added column, or when a board action would otherwise make a column disappear.

```yaml
columns: [backlog, todo, doing, review, done]
noStatusColumn: Inbox     # default: "No status"
types:                    # optional: type → color, see Type colors
  incident: orange
wip:                      # optional: column → WIP limit, see WIP limits
  doing: 3
```

A key with no value (`types:`) means the default, without a warning.

## UI (v1)

Actions:

- Move cards between columns (drag & drop)
- Create card
- Edit front-matter fields (known fields; unknown are read-only)
- Edit body (plain markdown textarea)
- Archive / unarchive
- "Show archived" toggle (archived cards greyed out; they never create columns)
- History view per card
- Attachments: upload by button, drop or paste; listed in the card dialog (see Attachments)
- Link to a card: 🔗 in the card dialog copies its link (see Card links)
- Ctrl/⌘+Enter in the card dialog saves the card (in the comment box it adds the comment instead)

**No delete** in v1. Remove the file yourself.

### Comments

Stored in the card file as a `## Comments` section between the body and `## Changelog`:

```markdown

## Comments

### 2026-11-17T09:12:00Z marcus

Session timeout is 5 minutes.
Checked in staging.

## Changelog

- 2026-11-17T09:12:00Z marcus comment: added
```

- One `### <ISO UTC> <who>` heading per comment, oldest first; text is markdown and may be multi-line.
- Headings (`#`–`###`) inside a comment are demoted to `####` so they can't end the comment or section.
- Add-only in the UI; edit or delete by editing the file. Each add logs `comment: added` in the changelog.
- Hidden from the body textarea; shown in a "Comments (n)" section that is collapsed by default, like History (both collapse again whenever a card is opened), with a list and an "Add comment" box (⌘/Ctrl+Enter submits). Cards show a 💬 count. Search includes comment text.

### Card links

Every card has a link, so it can be pasted into chat, a ticket or a note. Client-side only: no server or API change.

- Format: `http://localhost:<port>/#card=<card path>`, URL-encoded (`#card=fix-login-bug.md`, `#card=frontend%2Ffix-login-bug.md`). The file name never changes, so the link is stable; after a lane move it still opens the card by file name (see Swimlanes). The host and port are the sender's own; a team that shares a board should agree on a port.
- The address bar follows the dialog: opening a card (click, Enter or link) sets the hash, closing it clears the hash. Back/Forward therefore open and close cards.
- Arriving on a link opens the card once the board has loaded, and again on every hash change.
- Archived cards open even when "Show archived" is off; filters never affect the dialog.
- A link to a card that doesn't exist shows "No card `<name>`" in the error banner and clears the hash. It is checked on load and on hash change, not on live updates, so the dialog can't reopen after being closed.
- Changing the link while the dialog is open switches cards without asking, like Esc, which also drops unsaved edits.
- The 🔗 button sits in the dialog header, left of ✕, and copies the full URL. It shows "✓ Copied" for about 1.5 s. If the clipboard is refused, the link is shown in the error banner instead. Board cards carry no link icon.
- A failed save reopens the dialog with the typed values and restores the hash.
- Not in v1: links between cards, port-independent links.

### Filters

A row above the board: free-text search (heading, body, comments, attachment names), and selects for type, assignee and tag, each with a "No …" option. Options are built from the current cards. Filters combine, apply to archived cards too, are client-side only, and reset on reload.

### Column reordering

Drag a column by its header (⠿ grip) and drop it on either half of another column, or use the ‹ › buttons shown on hover/focus. The order is saved to `.markanban.yml`. "No status" is always first.

### WIP limits

A column can have a work-in-progress limit. It is a board-level fact, so it lives in `.markanban.yml` (card statuses stay plain, e.g. `doing`), set by hand only:

```yaml
wip:
  doing: 3
  review: 2
```

- The key is the column name as shown on the board, matched ignoring case and surrounding spaces. That includes the "No status" column under its `noStatusColumn` name. Archived is not a status and has no limit. If two statuses differ only in case, each gets the limit on its own.
- One limit per column, counting the active cards in it across all lanes. Archived cards never count. Filters don't change the count: the limit is about the team's system, not one person's view.
- The value must be a whole number ≥ 1. Anything else (`0`, `-1`, `2.5`, `three`, empty) skips that entry with a warning; to remove a limit, remove the line. A `wip` that isn't a map is skipped with a warning. Names that match no current column are ignored silently (an emptied column isn't a typo).
- Header of a limited column: `count / limit` (e.g. `3 / 3`), always the unfiltered count. Columns without a limit keep showing the filtered count.
- At the limit is the goal, so it looks normal. Over the limit (`4 / 3`), the whole column (header and every lane cell) gets the `--wip-over` theme tint and the header shows ⚠ (U+26A0, text, not emoji) with the label "over WIP limit" (tooltip and screen readers), so color is never the only signal.
- Limits never block: moves into a full column always go through, and hand edits can push a column over anyway. The warning is the signal; acting on it is the team's call.
- `/api/board` returns `limit` (number or `null`) and `count` on each column; the browser only shows them.
- Replay shows the limits too, with the count of replayed cards at that moment (all cards, ignoring the filter), tinting the column whenever it went over: a signal for retrospectives. It uses today's limits, because config changes aren't logged.

### Live updates & safe writes

- Server watches the folder (`fs.watch`) and pushes changes to the browser via Server-Sent Events. A watcher error (e.g. a folder vanishing while it is read) is logged and never stops the server; polling still picks up changes.
- It also polls every 3 seconds (card, attachment and config file names, sizes and mtimes; no contents), because synced folders (Drive for desktop, SMB shares) often fire no file events for remote changes. Always on, no flag. A failed poll (share briefly unreachable) is skipped, never an error.
- A card file that can't be read (permissions, etc.) is left out of the board with a warning; it never fails the whole board. A file that vanishes mid-listing is skipped silently.
- Every write re-reads the file from disk and applies only the targeted change (one field, or append one changelog line). Never write back a stale full copy.
- Writes run one at a time on the server, so two requests (two tabs, a double click) never edit the same old copy.
- The dialog sends only the fields the user changed, so field edits can't undo someone else's. The body is the one full replacement: each card in `/api/board` has a `bodyVersion` (a hash of its body only, so comments, field changes and moves never make it stale), and a body save sends the version it started from. If the body in the folder changed since, the server writes nothing (fields included) and answers 409 with the current body and its version. Same text as on disk is never a conflict.
- In the dialog, the conflict shows as a banner above the body, the user's text kept in place: "This card was changed in the folder while you were editing." with *Show their version* (read-only, to copy from), *Discard mine and reload* and *Save mine anyway* (saves again with their version as the base; the changelog logs `body: edited` as usual). A live update that changes the open card's body shows the same banner before Save, if the user has edited the body; an untouched body just follows the folder.

### Theming

- Every color, font, radius, border and shadow is a CSS custom property on `:root`. No hard-coded colors in components.
- A theme = one CSS file, activated by `<html data-theme="…">`. Themes may override any rule, not just variables (so a hand-drawn theme can change fonts, borders, rotation, filters).
- **Control and panel tokens.** Buttons, dropdowns and fields, and the Stats chart panels, read `--control-font`, `--control-radius`, `--control-border-width`, `--field-bg`, `--field-border`, `--panel-bg`, `--panel-border`, `--panel-border-width`, `--panel-radius`, `--title-font` and `--chart-font` (defaults in `style.css`). A theme restyles them by setting tokens rather than repeating rules, and may set them on part of the page only (custom properties inherit).
- Ships **light**, **dark** and **whiteboard** (the built-in themes). Default follows the OS (`prefers-color-scheme`, light or dark). Header dropdown: System, Light, Dark, Whiteboard; a manual choice is saved in `localStorage`.
- **Whiteboard** (`themes/whiteboard.css`, CSS only): an aluminium-framed whiteboard with a marker tray, column headers and dividers drawn in marker, cards as slightly tilted sticky notes whose color is the type color (no type = canary yellow), type underlined and tags written as `#tag`. Fonts: Permanent Marker (headings, Apache 2.0) and Covered By Your Grace (notes, OFL), bundled in `public/fonts/` with their licences and served by Markanban, so nothing is fetched from the internet; OS handwriting fonts are the fallback. Buttons, dropdowns and date fields on the board (header, filters, replay bar, Stats) are written in marker in a wobbly drawn outline, and the Stats charts sit on whiteboard panels in a drawn frame, with marker titles and handwritten axis labels: all through the tokens above, set on those parts only, so the card dialog keeps the normal light look.
- **Own theme** (`--theme path/to/name.css`): one CSS file from anywhere on disk, for this run only; Markanban remembers nothing. It is how a theme reaches people without becoming part of Markanban, so the menu stays short.
  - The file name is the theme's name and its label in the menu: `c64.css` is `data-theme="c64"`, shown as `c64`. The theme scopes its rules to `:root[data-theme="<name>"]`, like the built-in ones.
  - Checked at start-up, which exits with a message and code 1 when: the file doesn't exist or isn't a file, the name doesn't end in `.css`, the name has characters other than letters, digits, `-` and `_`, or the name is taken (`system`, `light`, or a file in `public/themes/`).
  - Self-contained: fonts and images go inside the file as `data:` URIs. Markanban serves that one file at `/theme.css` and nothing next to it, so pointing at a file in Downloads doesn't expose Downloads. The page never sees the path.
  - Read again on every request, so editing a theme is save and reload. A file that disappears while running gives a 404 for `/theme.css` and the board falls back to the light look; it never breaks.
  - The server adds the theme to `index.html` as it serves it: the stylesheet link, a menu option after the built-in ones, and `data-cli-theme="<name>"` on `<html>`. The flag wins at every page load (before first paint, so nothing flashes); the menu still switches for the moment, and that choice is saved as usual for runs without the flag.
  - **C64** (`themes/c64.css` in the repo, not in the npm package) is the example and the end-to-end test of this: the 8-bit home computer's start-up screen. A blue screen in a light blue border, only the 16 colors of the C64 palette (Colodore shades), square corners and hard shadows without blur. The board title sits between `****`, column heads are reverse-video bars (light red when over the WIP limit), cards are black windows framed in their type color (no type = light blue; the C64 has no pink, so pink is light red), and the filter row ends in `READY.` and a blinking cursor (still with `prefers-reduced-motion`). Fonts: Press Start 2P (title, column and lane heads, buttons, dropdowns, chart titles; upper case) and VT323 (all other text, scaled up with `font-size-adjust`), both OFL, embedded with their licence and limited to Latin so symbols fall back to OS fonts. The card dialog and Stats use the same look: black window, light blue frame.

### Card order (priority)

Order within a column is a priority signal: the top card is the most important. Each card carries its own position as `rank` in its front-matter, so a move only touches that card's file (no shared file to conflict on when the folder is synced).

- Sort: ranked cards by `rank` ascending, then unranked cards oldest first (`created`). New cards from **+** get no rank, so they land at the bottom.
- Placing a card gives it the number halfway between its neighbours (ranks start at 1000 and step by 1000). Unranked cards above the drop point get a rank first; cards below are left alone. When a gap gets too small (< 0.001), that one column is renumbered in steps of 1000.
- Moving to another column is one write: `status` (logged) and `rank` (not logged). Rank changes and renumbering are never logged.
- The browser only sends the intent, `place: { before: <card name> | null }` (null = bottom) on `PATCH /api/cards/:name`; the server computes ranks and returns cards in order.
- With a filter on, a card dropped above a visible card lands directly above that card.
- Keyboard: cards are focusable (Tab). Enter opens; Alt+↑/↓ moves within the column; Alt+←/→ moves to the bottom of the neighbouring column. Focus stays on the card.
- A hand-written rank that isn't a number is treated as unranked and shows ⚠️ on the card; the next move that places it fixes it.
- Archived cards keep their rank, so unarchiving puts them back where they were.

### Type colors

Cards are color-coded by `type`: a 4px stripe on the left edge plus a tinted type chip. The type is always shown as text too, and there is no legend.

- Palette (names, not hex): `red, orange, yellow, green, teal, blue, purple, pink, grey`. Each theme defines its own shade as `--type-<name>`, so colors fit light/dark (and future themes). Red and green also differ in lightness.
- Built-in defaults (no config needed):

  | Color | Types |
  | --- | --- |
  | red | bug, defect, incident |
  | orange | epic |
  | yellow | spike, research |
  | green | feature, story |
  | blue | improvement, enhancement |
  | teal | docs, documentation |
  | purple | design |
  | grey | task, chore |

- Any other type: uncolored chip. No type: no stripe.
- Override or extend in `.markanban.yml`; config wins over the built-in list:

  ```yaml
  types:
    incident: orange
    ops: pink
  ```

- Matching ignores case and surrounding spaces; otherwise exact (no plurals, no fuzzy matching).
- Colors are changed only via config or defaults, never in the UI.
- An unknown color name skips that entry (falls back to the built-in color, if any) and shows a warning listing the valid colors.

### Replay

A separate, read-only mode that plays back how cards moved across the board over time.

**Modes**

- Normal board: unchanged, plus one "▶ Replay" button in the header. No replay controls are visible.
- Replay mode: entered via that button. Board is read-only (no drag, no `+` buttons, no "+ Column", no card dialog, no "Show archived"; `#card=` links are ignored), live file updates are held until exit. The filter row stays, so you can replay a subset (e.g. one assignee). A control bar appears: play/pause, timeline slider, replayed date/time clock, Exit.
- Replay mode is unmistakable: the control bar starts with "● Replay · read-only" and is accent-tinted, the board gets an accent tint and frame, cards show a not-allowed cursor and a "Read-only during replay" tooltip, and pressing a card makes the Exit button pulse.
- Exit returns to the live board (loading any held updates) and removes the control bar.

**Playback**

- Starts at the beginning and plays at a fixed **8 hours per second**. No speed selector: drag the timeline slider to go faster, slower or backwards. Stops at the end; Play again restarts from the beginning.
- The timeline runs from the earliest event to the moment the board was loaded.

**Data (no extra file reads, no file changes)**

- The server builds the timeline from the changelogs it already reads (`replay()` in `src/board.ts`, tested) and returns it as `replay` in `/api/board`: `{ start, end, columns, steps }`. `steps[<file name>]` is a list of `{ at, status, archived }` (`at` in ms), each in force from `at` until the next. The browser only plays it back.
- A card appears at its earliest known time: `card: created` line → `created` field → file birthtime (or its first logged change, if earlier).
- Its starting column is the `from` of its first status change, else its current status.
- `archived` hides it; unarchive brings it back.
- Lines with an unreadable timestamp are skipped; out-of-order lines are sorted by time.
- Other field changes are not replayed; cards show their current heading and fields.

**Board**

- `columns` lists every status the timeline uses, plus the current columns, ordered by the normal column rules ("No status" first). Current columns always show; statuses no longer in use appear only while they hold cards.
- Only active cards are shown; archived ones are hidden.
- Moving cards slide between columns (Web Animations API, no dependency). New cards fade in, archived fade out. A new change restarts animations from wherever the cards are, so they never lag the clock. No animation when the OS asks for reduced motion.

**Card order**

- Ranks aren't logged, so order changes can't be replayed; cards in a replayed column are shown in their current order.

**Demo board**

- `npm run demo [folder]` (`src/demo.ts`, default `demo-board`) writes a board telling how Markanban was built: the real commit order, stretched over five weeks and dated back from today so the story ends just now. Cards sit in three lane folders (`1 Cards & files`, `2 Board`, `3 Sharing & release`) with the demo board's own card at the top level, and one card has a logged lane move. `.markanban.yml` sets WIP limits (doing 2, review 1); the story goes over each once, for long enough to see in Replay (about a day of board time, a few seconds of playback), with a comment saying why, and is within the limits at the end. Cards are written with `newCard`/`applyChange`, exactly as the UI would. Refuses a folder that isn't new or empty; never overwrites. A dev script, not part of the CLI.

**Known gap (accepted)**

- Edits made outside the UI aren't in the changelog, so such a card jumps to its current state at the end. Replay is only as complete as the changelog.

### Swimlanes

Lanes are horizontal rows that share one set of columns. A lane is a folder in the board folder; there is no config.

**Which folders are lanes**

- A visible folder `X/` directly in the board folder is a lane, unless `X.md` sits next to it (then it is that card's attachment folder). Lane cards are the `*.md` files directly in it, with the same rules as top-level cards; a lane card's attachments are in `X/<card>/`.
- A folder is a lane only while it holds at least one card file (archived ones count). Folders without cards (`images/`, orphan attachment folders) are not shown and give no warning.
- One level only. A folder inside a lane that isn't a lane card's attachment folder is ignored; if it holds `*.md` files, a warning says they are not shown.
- A hand-made `X.md` next to a lane folder `X/` that holds cards turns that folder into its attachment folder; a warning names both. New cards from the UI never take a name whose folder already holds files (`frontend-2.md`).

**Board**

- No lanes: the board looks exactly as before.
- With lanes, top-level cards form the first lane, without a header, shown only when it has active cards. Named lanes follow in natural, case-insensitive name order (`lane 2` before `lane 10`); the label is the folder name as written. Order them with a prefix such as `1 Frontend`.
- Column headers show once, at the top. Each named lane has a full-width header with its name and active card count. Archived cards share one Archived column.
- Clicking a lane header (a button, so Tab and Enter work too) collapses the lane to its header, with a "3 cards" note in each column. Clicking again opens it. Collapsed lanes are a per-person view setting kept in the browser (`localStorage`, per board folder name), never in the board folder; they stay collapsed in Replay. A card dropped on a collapsed lane goes to the bottom of that column; Alt+↑/↓ skips collapsed lanes. The top-level lane has no header and can't collapse.
- Lanes always show while filtering, even when empty. There is no lane filter, and search doesn't match lane names.
- `/api/board` returns `lanes` (named lanes in order, with `null` first when top-level cards are shown) and each card's `lane` (folder name or `null`).

**Moving between lanes**

- Lanes are created and removed in the file system only. The UI moves cards between lanes that exist.
- Dragging a card into another lane's cell moves it there (and to that column). The keyboard moves within the card's lane cell; Alt+↓ on the bottom card of a cell moves it to the top of the same column in the next lane, Alt+↑ on the top card to the bottom of the previous lane (the top-level lane counts as the first), so the opposite key undoes it.
- A move renames the card file into the target folder and moves its attachment folder with it (folder first; if the card can't follow, the folder is moved back). It is logged as `lane: (none) → frontend`. The browser sends `lane: <name> | null` on `PATCH /api/cards/:name`; the server checks the lane exists.
- A move is refused when the target already has a card file or a folder with that name ("frontend already has fix-bug.md"). Names never change to make room.
- A card link to a path that no longer exists opens the card if exactly one card has that file name, so links survive lane moves.
- New cards from "+" are created at the top level.
- Replay shows every card in its current lane; lane moves are not replayed.

### Attachments

Every file in a sibling folder named after the card file is an attachment: `fix-login-bug.md` → `fix-login-bug/`. The folder is the truth, so files dropped in by hand count too. Card filenames never change, so the link can't break, and a relative body link (`fix-login-bug/shot.png`) works in any markdown viewer.

**Dialog**

- An "Attachments (n)" section below the body, above Comments. Collapsed by default, like Comments and History; opens after an upload.
- One link per file, filename only, opening in a new tab. No previews, no sizes.
- Hidden while creating a card (no file yet, so no folder name).
- Cards show a 📎 count. Search matches attachment filenames.

**Upload**

- An "Add file" button (native file input), dropping a file anywhere on the dialog, or pasting when the clipboard holds a file (pasting text still works as before).
- The folder is created on the first upload. The original name is kept; on collision `-2`, `-3`… (the same logic as new card filenames). Never overwrites. Names are sanitized: no path, no leading `.`, no control characters.
- Raw request body with a required `X-Markanban: 1` header (the CSRF guard for uploads: a cross-site page can't send it without a CORS preflight, which is never answered). Max 50 MB. Streamed to a temp file, then renamed into place.
- Logs `attachment: added <name>` in the changelog. The file is saved first; if the log line fails, the upload stays and a warning is shown. Files added by hand are not logged. Replay ignores these lines.

**Serving**

- Only png, jpg, gif and webp are shown inline; everything else is sent as `Content-Disposition: attachment`. Every response has `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`, so an `.html` or `.svg` attachment can't run script against the API.
- `GET /api/cards/<card>/attachments/<file>` serves a file; `POST /api/cards/<card>/attachments?name=<file name>` uploads one and returns `{ name }` (plus `warning` if the log line failed).
- Paths are `[<lane>/]<card>/<file>` only: no `..`, no hidden files. Checked in `storage.ts`.

**Live updates and storage**

- The 3-second poll also checks each card folder and each lane folder (names, sizes, mtimes; no contents).
- `storage.ts` gets `listAttachments`, `readAttachment` and `writeAttachment`, so all file access stays in one module.

**Edge cases (accepted)**

- Archiving leaves the folder alone. A card file renamed or deleted by hand leaves an orphan folder, which is ignored and never touched. A sync-conflict copy (`name (1).md`) has no attachments of its own.

**Not included**

- Removing attachments in the UI (remove the file yourself), previews or thumbnails, inserting links into the body.

## Tech

- TypeScript on Node 22+, published as compiled JS (runs via `npx`).
- Runtime dependency: `yaml` (Document API, preserves comments/order). Dev: `typescript`.
- Server: `node:http`, `fs.watch` + polling, SSE. Frontend: plain HTML/CSS/JS, native drag & drop, no framework.
- Storage module with exactly eight operations: `list`, `read`, `write`, `move`, `watch`, and `listAttachments`, `readAttachment`, `writeAttachment`. No other abstraction.
- Security: bind to `127.0.0.1` only. All file paths resolved and verified to be inside the board folder: no `../` escape, and no symlink whose real path is outside it (a board folder that is itself a symlink works). JSON writes require `application/json`, uploads require the `X-Markanban: 1` header (both force a CORS preflight, which is never answered). Attachments are served with `nosniff` and `CSP: sandbox`; only safe image types inline.
- Preserve line endings (CRLF on Windows). A file with mixed endings is written with the one most of its lines use. macOS primary; Linux/Windows should work via Node.

## Shared folders

Sharing a board = putting the folder in a sync client's folder (Google Drive for desktop, Dropbox, OneDrive) or on a network share; each person runs Markanban locally. The folder is a CLI path, never a cloud URL; no cloud API, OAuth or extra dependency.

- Other people's changes arrive via the 3-second poll above.
- Two people editing the same card within the sync delay is resolved by the sync client, not Markanban: some create a conflict copy (shown with ⚠️), Google Drive keeps the newest file and the other version is in Drive's version history. Accepted and documented; no locks.

## Stats

**Goal.** A lightweight dashboard with three flow charts for the board: lead time, throughput and work in progress (WIP). Computed on the server from the changelogs Markanban already reads (like Replay), shown read-only in the browser. Ideas borrowed from Statsinator, kept small.

**Mode.** A "Stats" header button opens the dashboard in place of the board, closed like Replay; the URL gets `#stats`, so reload and back keep it. The filter row is hidden (Stats has its own controls). Folder changes re-fetch `/api/stats` with the same choices. The chosen start, end, type, WIP columns and throughput resolution are kept in `localStorage` (`markanban-stats`) as personal view preferences, never in the folder; the date range is not remembered, so it starts as the last 12 weeks each time. A remembered column that no longer exists falls back to the default with a warning once (the browser then remembers what the server used). Clicking a lead-time dot opens the card dialog on top. A tab bar (Board | Stats | Replay) can come later if the button feels wrong.

**Dataset.** Opening Stats calls `/api/stats`. The server builds every card's timeline of status and archive changes from the changelogs it already reads (the same data as `replay()`, plus each card's type), computes the series and discards it. Nothing is cached or written.

**Controls.** Three selects above the charts: start column, end column, and type (all types, each type, or "No type", options as in the board's filter row). They are view choices, not board facts, so nothing goes in `.markanban.yml`. The browser sends them (`GET /api/stats?start=doing&end=done&type=bug`; columns by their label as shown on the board, `type=` empty means cards without a type, no `type` means all); the server computes every series in tested code (`src/stats.ts`) and the browser only draws it (`public/charts.js`). Defaults: start = the second status column (the first on a board of two), end = the last. An unknown column or unreadable date falls back to the default with a warning naming the valid values.

**Date range.** Two date inputs shared by all charts, default the last 12 weeks (clipped to the first event), sent as `&from=…&to=…`. Lead time shows cards that finished in the range, and its percentiles use only those; throughput and WIP show the periods and days in the range. Days, weeks and months follow the server's local time zone; the changelog stays UTC. The end date is capped at today, with a warning (the date inputs don't offer later days): days that haven't happened have no WIP or throughput to show.

**Started and finished.** Column order is the board's normal order.

- A card has *started* the first time it enters the start column or any column after it, and has *finished* the first time it enters the end column or any column after it. Skipping the start column still counts as starting.
- Rework: lead time runs from the first start to the last finish, and throughput counts the card once, when it last finished. A card moved back out of the finished range is unfinished again (done means done): it leaves past lead time and throughput until it finishes again, so earlier charts can change. The dashboard says how many cards that finished in the range have since been reopened.
- Only logged moves count: status changes in the changelog, and the column a card was made in when it has a `card: created` line. A card with no logged move across a boundary (e.g. hand-made straight into `done`, or moved there outside the UI) is left out of lead time and throughput, and the dashboard shows how many were left out. It still counts in today's WIP by its current column.
- An end column that isn't after the start column returns a warning and empty charts; never swapped.

**Card created.** The start select also offers *Card created* (first, italic, set apart from the real columns), so lead time can run from the moment a card existed: the customer's view, waiting included. It is a start option only: never an end column or a WIP checkbox (no card stays in it).

- Its time is the `card: created` changelog line, else the `created` field. Never the file birthtime (sync clients and copies reset it): a finished card with neither has no creation time, so it is left out of lead time (still in throughput, which depends on the end column only), and the dashboard says how many of the cards that finished in the range were left out. If a logged move comes earlier (a hand-edited `created`), the earliest counts, so lead time is never negative.
- Nothing is written to card files; the event exists only in the Stats dataset. A hand-made card gets its `created` field on its first edit on the board.
- The browser sends it as `created=1` instead of a `start` label, so a real column named "Card created" still works. WIP ticks every column before the end column by default.

**Charts.** Hand-written inline SVG in `public/`, no chart library (keeps `yaml` the only runtime dependency); colors from theme tokens. The server returns the points and percentiles. If hand-drawn charts prove painful, the fallback is one plain-JS library served from `node_modules` (uPlot or Chart.js), not a React one.

- Lead time: scatter, x = finish date, y = days, horizontal p50 and p85 lines. Percentiles are nearest-rank: the `ceil(N × p)`th smallest value, so "85% of cards finished within p85 days" holds exactly (with 20 cards, p85 is the 17th value). Hover shows the card heading, click opens the card.
- Throughput: bars per day, ISO week (Monday start) or calendar month, chosen next to the chart (default week, sent as `&per=day|week|month`, remembered like the other choices). A week or month cut by the date range is marked partial; an unknown `per` falls back to week with a warning.
- WIP: stacked bars per day, one segment per column, for the columns ticked in the WIP chart's own checkboxes (all columns in board order; starts ticked from the start column up to, not including, the end column). A card counts in the column it was in at the end of the day; archived cards drop out when archived. Segment colors cycle through the existing `--type-<color>` tokens in column order, so every theme already covers them.
- Not included: windowed percentiles, CFD, flow efficiency, forecasting.

**Lanes and small data.** Stats counts every lane together, column by column; there is no lane select. With no finished cards in the range, lead time and throughput say so instead of drawing empty axes. Below 5 finished cards the dots are drawn without p50/p85 lines. Each chart states how many cards were left out for having no logged moves.

**Type.** A card's current `type` is used for its whole history (type changes are not replayed, as in Replay).

**Tests.** The stats computation in `src/` gets `node:test` cases for every rule above: skipping, rework, no-history exclusion, end-of-day counting, partial weeks, local-time buckets, percentile snapping and the 5-card threshold.

### Stats export

**Goal.** Hand a board's flow history to Statsinator, which imports a JSON array with one row per status change and does its own filtering and charts. Read-only: nothing in the board folder is written.

**CLI only.** `markanban ./my-board --export stats.json` reads the board, writes the file and exits: no server, no browser, no endpoint. A missing board folder is an error (no folder is created to export it). The file is written as UTF-8 wherever the user points it, overwriting an existing one, like `cp`. Not stdout: `>` in Windows PowerShell 5 writes UTF-16. It prints `Exported N rows from M cards to <file>`, plus how many cards were left out for having no logged moves.

**Whole board.** Every card, archived ones and every lane included. No start/end column, type or date range: filtering happens in Statsinator.

**Rows.** From the same timeline as Stats (`cardTimeline`), logged events only:

- `card: created` → a row for the column it was made in, without `from_status`.
- Each logged status change → a row with `from_status`.
- Archive changes and the unlogged jump to a card's current state (edited outside the UI) are skipped. A card with no logged moves gives no rows.

**Fields**, in the template's order, values as raw as possible:

| Field | Value |
| --- | --- |
| `issue_key` | Card path without `.md`: `fix-bug`, `frontend/fix-bug` |
| `issue_type` | `type`; left out when the card has none |
| `status`, `from_status` | Status as written; no status → the no-status label (default "No status") |
| `event_date` | Changelog timestamp, ISO UTC with `Z` |
| `issue_created` | The *Card created* time from Stats (`card: created`, else `created`, never the birthtime, earliest logged move if sooner); without one, the card's first row's `event_date` |
| `labels` | Tags joined as one string (`ui, auth`), from either tag form; left out when none |

A card's current type and tags are used on all its rows, as in Stats.

**Output.** Rows sorted by `issue_key`, then `event_date`, so two exports of the same board are identical. `JSON.stringify(rows, null, 2)` and a newline; an empty board gives `[]`. The rows come from a pure `statsExport` in `src/stats.ts` (tested); `src/cli.ts` writes the file.

## Launcher (Proposed)

A plan, not a task: build it when the user asks.

**Goal.** People who never open a terminal can use a board. Someone comfortable with the terminal sets it up once, and everyone else double-clicks a file in the shared board folder. The folder stays the database: the launcher is a visible file in it that anyone can delete, and Markanban remembers nothing outside the folder (no recent boards, no registry).

**Command.** `markanban [folder] --add-launcher` writes the launchers into the board folder and exits; it doesn't start the board. It is a flag rather than a subcommand because the folder is already the CLI's only plain argument.

- It always writes both, because a shared folder is used from both macOS and Windows:
  - `Open board.command` (macOS, executable): `cd "$(dirname "$0")" && npx markanban@latest .`
  - `Open board.cmd` (Windows, CRLF): the same with `cd /d "%~dp0"`.
- No Linux launcher; Linux users are comfortable in a terminal.
- It never overwrites. An existing launcher is left alone and named in the output. It prints the files it wrote.
- The launchers aren't `.md`, so they never show as cards.

**Running.** A double-click opens a terminal window that shows Markanban's output. Closing the window stops the board, and errors show there. Nobody types anything. Accepted for the first version.

**Needed with it**

- `storage.ts` writes the `.command` file with the executable flag. `storage.write` resets the file mode, so this needs its own small operation; file access stays in one module.
- Automatic port: when the port is taken and `--port` wasn't given, use the next free one instead of failing. Two boards opened by double-click would otherwise both ask for 4242.
- Tests: both files and their contents, CRLF in the `.cmd`, the executable flag (skipped on Windows), never overwriting.
- README: a short "Without a terminal" section. Teammates install Node once (a normal graphical installer), then double-click `Open board`.

**Check before building.** Put an executable `.command` file in a Google Drive and a Dropbox folder, open the folder on another Mac and double-click it. If sync strips the executable flag or macOS blocks the synced script, change the plan (for example, teammates right-click → Open once, or the launcher is run through `sh`) before writing code.

**Later, only if the terminal window confuses people**

- Stop the server a short while after the last browser tab closes.
- Show startup errors (folder can't be read, and so on) on the board instead of only in the window.
- A single double-clickable program (Node's single executable applications) so teammates don't need Node. Only with code signing, because macOS and Windows block or warn about unsigned programs.

**Accepted**

- Each launch runs `npx markanban@latest`, so it needs the network and picks up new releases.
- Teammates need Node 22.18 or newer installed.

## Known edge cases

- **User headings named like our sections.** Sections are found by the last `## Changelog` and the last `## Comments` before it, and headings inside comments are demoted to `####`, so comments can't break sections. But if a card body uses `## Comments` or `## Changelog` as its own heading and the card has no such section yet, Markanban reads that text as its section. Impact: a misread card, never data loss (the body is never rewritten by section logic). `---` dividers would not help (ambiguous with thematic breaks, setext headings and front-matter). If this shows up in practice: write an invisible marker such as `<!-- markanban:comments -->` above our headings and upgrade existing files on write.

## Deferred (not v1)

- Blocker marker on a card (e.g. a `blocked` field holding the reason), shown prominently on the board
- WIP limits per lane
- Board-level default theme in `.markanban.yml`
- Replaying lane moves
- Lane select in Stats
- Drop-in themes: the server lists `public/themes/*.css` and fills the theme menu from it (label from a comment in the file), so a new theme is one file
- Themes in the board folder: a team's own theme CSS next to its cards

## Out of scope

Kept out so Markanban stays a kanban view over files. Each would add state outside the folder, turn it into a server for others, or make the UI the place where the board is managed instead of the files.

- A hosted version, accounts, or access from other computers (a LAN flag)
- Logging edits made outside the board (needs remembered copies of earlier file contents)
- Deleting cards, creating or reordering lanes, or setting WIP limits in the UI: do it in the folder or `.markanban.yml`
- Different statuses per lane
- Editing unknown front-matter fields in the UI
- A `.markanban.yml` in the run folder pointing at a board somewhere else

## Browser build (tried and rejected, 2026-11)

We spiked a version that runs without `npx`: a hosted page, an installable PWA and a single `markanban.html`, for Chrome and Edge, reading the board folder through the File System Access API. We also considered an Electron wrapper for the same goal. We dropped both. This note is here so nobody tries again without new reasons. The spike's code was not kept.

What the spike had:

- `src/core.ts`: the API taken out of `server.ts` (`createApi(storage).handle(request)`), so the same routes could answer a page's `fetch()`.
- `src/layout.ts`: lane, attachment and card-name rules taken out of `storage.ts`, so Node and the browser shared them.
- `web/`: a shell (folder picker, IndexedDB registry of folder handles, permission prompts, and a shim that answered `fetch('/api/…')` and stood in for `EventSource`), a browser storage over directory handles, and an esbuild build that produced a static site and one inline HTML file.
- A board `id:` in `.markanban.yml`, created when a link was copied, so a link could find the same folder on another computer through the registry.
- A scenario that ran the same API steps against Node storage and browser storage and compared the bytes. It passed, also from `file://`.

Why we backed out:

- **Not everything is a file any more.** The list of opened folders, and the permission to open them, lived in browser storage (IndexedDB handles) tied to one origin. Changing the URL would lose everyone's saved boards. Links needed a new `id:` written into the user's config. Markanban's only state should be the folder.
- **Too much machinery for the gain.** A second storage implementation, a transport shim, a build step and bundler (esbuild), a hosting origin to choose and keep, a service worker, and CI to publish it all. The runtime is meant to be Node built-ins plus `yaml`.
- **A weaker product in places.** Chrome and Edge only. No file events, so a 3 s poll. Moves aren't atomic without native `move()`. Chrome refuses some top-level folders. Permission prompts come back after a restart.
- **A bigger trust boundary.** Whoever can change the hosted page can read and write every folder a person has granted it. With `npx`, the code runs locally from a package the person chose to run.
- Electron avoids the browser limits, but it ships a whole browser runtime, needs signing and auto-update, and is heavier than everything above.

`npx markanban` stays the only way to run Markanban. Two parts could come back on their own if they prove useful: a transport-free API module taken out of `server.ts` (if a second backend ever appears behind the storage seam), and board ids in links (if links between computers become a real need).
