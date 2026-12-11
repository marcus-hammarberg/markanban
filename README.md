# Markanban

Turn a folder of markdown files into a live kanban board. Each file is a card, and every change is saved back to the file. Point it at a folder and you're done: the board is built from what's in the files. No database, no account, no setup.

![The demo board in the light theme: columns from backlog to done, cards with type, assignee and tags, grouped in swimlanes](docs/screenshots/board-light.png)

<img src="docs/screenshots/board-whiteboard.png" width="49%" alt="The demo board in the Whiteboard theme: hand-drawn columns and cards as sticky notes"> <img src="docs/screenshots/stats-dark.png" width="49%" alt="Stats in the dark theme: lead time dots with the 50% and 85% lines, and throughput per week">

The folder is the database: cards, lanes, attachments, settings and history are all plain files in it, so copying the folder copies the whole board. Your cards stay plain markdown files. Edit them in the board, in your editor, or both at the same time; the board updates live.

## Quick start

You need [Node.js](https://nodejs.org) 22.18 or newer.

```sh
npx markanban ./my-board
```

This opens the board in your browser at <http://localhost:4242>. The folder is created if it doesn't exist yet; leave it out to use the current one. The first run takes a little longer while it downloads.

To try the latest unreleased version straight from GitHub (it builds on the first run): `npx github:marcus-hammarberg/markanban ./my-board`.

| Option | What it does |
| --- | --- |
| `--port 4242` | Port to run on |
| `--user anna` | Your name in comments and history (see [Who you are](#who-you-are)) |
| `--theme c64.css` | Use your own theme (see [Create your own theme](#create-your-own-theme)) |
| `--no-open` | Don't open the browser automatically |
| `--export stats.json` | Write the board's status history as JSON for [Statsinator](#exporting-to-statsinator), then exit |
| `--help` | Show usage |

### Starting a new board

A new, empty board shows only **+ Column**. Click it to add your first column (for example `todo`), then use the **+** in that column to create your first card. Or just drop a few `.md` files into the folder; they show up right away.

## Cards

A card is any `.md` file directly in the folder, or in a lane folder (see [Swimlanes](#swimlanes)). `README.md` and hidden files are ignored. A file doesn't need anything special to be a card:

```markdown
Just an idea I had.
```

That shows up in a **No status** column. Add front-matter to give it more:

```markdown
---
status: doing
type: bug
assignee: anna
tags: ui, auth
priority: high
---
# Fix login bug

Users get logged out after 5 minutes.
```

Every field is optional:

| Field | Meaning |
| --- | --- |
| `status` | The column the card is in |
| `type` | Free text, e.g. `bug` or `feature`; also sets the card's [color](#colors) |
| `assignee` | Who is working on it |
| `tags` | `ui, auth` or `[ui, auth]` |
| `heading` | The card title. Without it, the first `# Heading` in the text is used, then the file name (`fix-login-bug.md` → "fix login bug") |

Any other field (like `priority` above) is kept as-is and shown as a small label on the card. Markanban also adds a `rank` field when you reorder cards; it stores the card's position and isn't shown.

## Columns

Columns come from the statuses on your cards, so a new status gives you a new column. They're ordered the way you'd expect (`backlog`, `todo`, `ready`, `doing`, `in progress`, `review`, `done`), with any others after them alphabetically.

To change the order, drag a column by its header (⠿), or hover over the header and use the ‹ › buttons. Your order is saved in `.markanban.yml`, and columns listed there stay visible even when they're empty. A column also stays when you move or archive its last card on the board. Use **+ Column** to add a new one, or drop a card on it to give the card a new status.

### WIP limits

Give a column a work-in-progress limit in `.markanban.yml`:

```yaml
wip:
  doing: 3
  review: 2
```

The column header then shows `2 / 3`: every card in the column, in all swimlanes, against the limit. Filters don't change that number, and archived cards don't count. When a column goes over its limit, it turns red and the header shows ⚠. You can still move cards into it; the limit is a signal for the team, not a lock. Replay shows when columns went over (against today's limits), which is handy in a retrospective.

## Swimlanes

Swimlanes are rows across the board, one per folder, all sharing the same columns. To add one, create a folder in the board folder and put (or move) a card file into it:

```text
team-board/
  triage-inbox.md        ← top row, without a header
  1 Frontend/
    login-button.md      ← the "1 Frontend" lane
  2 Backend/
    rate-limit.md
```

- A folder is a lane as long as it holds at least one card. Empty folders and folders without cards (`images/`, say) don't show.
- A folder next to a card with the same name (`login-button/` next to `login-button.md`) holds that card's [attachments](#attachments), so it isn't a lane.
- Lanes are sorted by name. Put a number in front (`1 Frontend`, `2 Backend`) to choose the order.
- Lanes are one folder deep: folders inside a lane aren't lanes, and a warning tells you if cards are hiding there.
- Drag a card into another lane to move it there; its file and attachments move along, and the history records `lane: 1 Frontend → 2 Backend`. With the keyboard, Alt+↑/↓ past the top or bottom of a lane moves the card into the lane above or below. A card can't move into a lane that already has a file with the same name.
- Click a lane's name to collapse it to one line (click again to open it). Each person's collapsed lanes are remembered in their own browser.
- New cards from **+** start in the top row. Board links to a card keep working after it moves to another lane.

Lanes are made and renamed in Finder or Explorer, not on the board. Boards without folders look exactly as before.

## Working with cards

- **Move** a card by dragging it to another column, or up and down within one. The order is your priority: the top card matters most. A line shows where the card will land.
- **Keyboard**: Tab to a card, Enter opens it, Alt+↑/↓ moves it up or down, Alt+←/→ moves it to the next column.
- **Create** a card with the **+** in a column header. It becomes a new file named after its heading.
- **Edit** by clicking a card: change its fields and text, then **Save** (or press Ctrl/⌘+Enter).
  If someone changes the card's text in the folder while you're editing it, a banner says so. Your text stays put; you can look at theirs, discard yours, or save yours anyway.
- **Link** to a card with the 🔗 in its dialog: it copies an address (like `http://localhost:4242/#card=fix-login-bug.md`) that opens the card. Teammates need to use the same port.
- **Comment** in the Comments section at the bottom of the card (collapsed until you open it, with the number of comments shown). Comments are saved in the card file.
- **Attach files** in the Attachments section of the card: **Add file**, drop a file on the card, or paste one (a screenshot, say). See [Attachments](#attachments).
- **Archive** cards you're done with. They disappear from the board; tick **Show archived** to see them again and unarchive. There's no delete button: to remove a card for good, delete its file.
- **Filter** with the row above the board: search text (headings, card text, comments and attachment names), or pick a type, assignee or tag.
- **Replay** shows how the board got here: **▶ Replay** in the top right plays back how cards moved between columns, 8 hours per second. Drag the slider to jump around, and use the filters to follow one person or tag. The board is read-only while replaying; **Exit replay** brings back the live board.
- **Stats** shows how work flows, from the card history: **Stats** in the top right opens three charts. **Lead time** is how many days each card took from the start column (or from when it was created: pick *Card created*) to the end column you pick (dots, with lines where half and 85% of cards finished); click a dot to open the card. **Throughput** is how many cards reached the end column per day, week or month (pick one next to the chart). **Work in progress** is how many cards sat in each column at the end of every day; tick the columns to count. Pick a type to look at one kind of card, and a date range (the last 12 weeks to begin with). **Back to board** returns.
- **Theme**: the board follows your system's light or dark mode. The theme menu in the top right picks System, Light, Dark or Whiteboard, which turns the board into a whiteboard covered in sticky notes. You can also bring your own: see [Create your own theme](#create-your-own-theme).

## History and comments

Every change you make on the board is recorded at the bottom of the card file, with who made it and when:

```markdown
## Comments

### 2026-11-17T09:12:00Z anna

The session timeout is 5 minutes.

## Changelog

- 2026-11-17T09:00:00Z anna card: created
- 2026-11-17T09:10:00Z anna status: todo → doing
- 2026-11-17T09:12:00Z anna comment: added
```

The card view shows comments and history separately from the card's text. Changes made directly in the file aren't recorded.

## Exporting to Statsinator

To look at the board's flow in Statsinator, export its history and import the file there:

```sh
npx markanban ./my-board --export stats.json
```

This writes one row per status change for every card, archived ones too, then exits without starting the board. A card is identified by its file name without `.md` (`frontend/fix-login` in a lane); its type and tags come along as `issue_type` and `labels`. Only moves recorded in the history are exported, so a card that was never moved on the board is left out (the export says how many). Filtering by type or date happens in Statsinator.

## Colors

Cards get a colored edge based on their `type`. Common types have colors out of the box:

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

Other types have no color until you add them to `.markanban.yml` (below).

## Settings: `.markanban.yml`

Optional. It lives in the board folder and is created for you the first time you reorder columns, add a column, or empty one by moving or archiving its last card.

```yaml
columns: [backlog, todo, doing, review, done]   # column order
noStatusColumn: Inbox                           # name of the "No status" column
types:                                          # colors per type
  incident: orange
  ops: pink
wip:                                            # WIP limit per column
  doing: 3
```

Colors: `red`, `orange`, `yellow`, `green`, `teal`, `blue`, `purple`, `pink`, `grey`. If something in the file is wrong, the board still works and shows a warning telling you what to fix.

## Who you are

Comments and history use your name. Markanban picks it from, in order:

1. `--user anna`
2. the `MARKANBAN_USER` environment variable (e.g. `export MARKANBAN_USER=anna` in your shell profile)
3. your computer's login name

## Attachments

A card's files live in a folder next to it with the same name: the attachments of `fix-login-bug.md` are the files in `fix-login-bug/`. Every file in that folder is an attachment, so you can also drop files in with Finder or Explorer; they show up within a few seconds. Cards with attachments show 📎 and the number of files.

- Uploading keeps the file's name. If the name is taken, the new file becomes `shot-2.png`, `shot-3.png`, and so on; nothing is ever overwritten. Files can be up to 50 MB.
- Uploads from the board are recorded in the history (`attachment: added shot.png`); files you add by hand aren't.
- Clicking an attachment opens it in a new tab. Images (png, jpg, gif, webp) show in the browser; other files download.
- To link a file from the card text, use its path: `![](fix-login-bug/shot.png)`. That works in any markdown viewer.
- There's no remove button: delete the file from the folder.

## Sharing a board

Put the folder in a synced folder (Google Drive for desktop, Dropbox, OneDrive) or on a network share, and have each person run Markanban on their own computer, pointed at their local copy:

```sh
cd ~/"Library/CloudStorage/GoogleDrive-<you>/My Drive/team-board"
npx markanban
```

Each person's changes are recorded under their own name, and other people's changes show up on your board within a few seconds of syncing.

If two people change the same card at almost the same moment, the sync service decides what happens. Dropbox and OneDrive create a conflict copy (like `card (1).md`), which shows a ⚠️ so you can sort it out. Google Drive keeps the newest version; the other one is in the file's version history in Drive.

Markanban only accepts connections from your own computer; it isn't reachable from the network.

## Create your own theme

A theme is one CSS file, and it can live anywhere: it doesn't have to be in Markanban's own theme folder. Start Markanban with it:

```sh
npx markanban ./my-board --theme ~/themes/c64.css
```

The theme is added last to the theme menu and used every time the page loads while Markanban runs with `--theme`. Pick another theme in the menu to switch for a moment. Without the flag, the menu is back to the built-in themes.

For an example, download [`themes/c64.css`](themes/c64.css): the blue start-up screen of an 8-bit home computer, with pixel fonts.

- **The file name is the theme's name.** `c64.css` is called `c64`, and its rules go under `:root[data-theme="c64"]`. Use letters, digits, `-` and `_`; `system`, `light`, `dark` and `whiteboard` are taken.
- **Restyle with the tokens.** Redefine the custom properties from [`public/style.css`](public/style.css) (colors, fonts, radius, shadows, the control and panel tokens) including every `--type-<color>`. You may override any other rule too.
- **One file, nothing next to it.** Markanban serves only that file, never its folder, so fonts and images go inside it as `data:` URIs. Encode a font with `base64 -i font.woff2` (macOS) or `base64 -w0 font.woff2` (Linux) and use it as `src: url("data:font/woff2;base64,…")`. Keep the font's licence with it; `c64.css` has it in a comment at the end.
- **Save and reload.** The file is read again on every page load, so you see each change right away.

## Limitations

- Replay shows every card in the lane it's in now; moves between lanes aren't replayed.
- Card text and comments are shown as plain text; markdown isn't rendered yet.
- Changes made outside the board (in an editor or by sync) aren't recorded in the history, so Replay can't show them: such a card jumps to where it is now at the end. Stats leaves such cards out of lead time and throughput, and says how many.
- A card file Markanban can't read (for example, no permission) is left out and a warning names it.

## Contributing

Design and behaviour are described in [`SPEC.md`](SPEC.md). Development conventions are in [`AGENTS.md`](AGENTS.md).

```sh
npm install
git config core.hooksPath .githooks   # once: runs the checks before every push
npm run check                          # lint, type check and tests
npm start -- ./some-board
```

Changes go straight to `main`. The same `npm run check` runs on GitHub for every push.

To see Replay in action, generate a demo board: the story of how Markanban itself was built, about 20 cards dated over the last three weeks and sorted into three [swimlanes](#swimlanes). It has [WIP limits](#wip-limits) too: watch doing and review turn red when the story goes over them.

```sh
npm run demo -- ./demo-board   # needs a new or empty folder
npm start -- ./demo-board      # then press ▶ Replay
```
