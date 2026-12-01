# Markanban

Kanban over a folder of markdown files. This glossary covers the flow language used by the board, Replay and Stats.

## Language

### Flow

**Start column**:
The column, chosen by the viewer, at which work on a card counts as begun.
_Avoid_: Start state, from status

**End column**:
The column, chosen by the viewer, at which work on a card counts as finished.
_Avoid_: Done state, stop status, to status

**Card created**:
The moment a card came into being, taken from its own file. Offered as a **Start column** so **Lead time** can include waiting before work began; never a column a card sits in.
_Avoid_: Created status, birthtime

**Started**:
A card that has entered the **Start column** or any column after it, by board column order.

**Finished**:
A card whose latest logged move put it in the **End column** or any column after it. A card moved back out is no longer finished.

**Lead time**:
Time from a card first becoming **Started** to it last becoming **Finished**.
_Avoid_: Cycle time

**Throughput**:
The number of cards that became **Finished** in a period, each card counted once.

**Work in progress (WIP)**:
The cards in a chosen set of columns at the end of a day, or their count. In Stats the viewer picks the columns; it is independent of the **Start column** and **End column**.
_Avoid_: Work in process

**WIP limit**:
The most active cards one column should hold, set per column in the board config. Counts one column, not the **Start column** to **End column** range.

## Flagged ambiguities

- "WIP" on the board header means the cards in one column (against its **WIP limit**). In Stats it means the cards across the columns the viewer ticked. Say "column count" for the first when the difference matters.

## Example dialogue

> **Dev:** This card went straight from `todo` to `review`. Start column is `doing`. Did it start?
> **Owner:** Yes. `review` is after `doing`, so it **Started** when it entered `review`.
> **Dev:** And it was reopened after `done`, then finished again?
> **Owner:** **Lead time** runs to the last finish, and **Throughput** counts it once, on that day.
