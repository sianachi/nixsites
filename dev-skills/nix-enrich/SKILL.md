---
name: nix-enrich
description: Enrich a Nix view - judge one view kind (board, calendar, sheet, drive, ...) as if it were a standalone application in its own category, find the table stakes and UX it lacks, and build the few that fit. Use when asked to enrich, audit or level up a view, or to say what a view is missing compared with dedicated apps.
---

# Enrich

A Nix view is a small application: someone who opens a Board expects a project board, someone who
opens a Sheet expects a spreadsheet. **Enrich** judges one view against that expectation - its
*reference class*, the category of dedicated apps a switcher would compare it with - and closes the
gaps that matter to one person running their life and work in Nix.

Enrich one view per run. Its output is a judgement (step 4), the enriched view when asked to build
(step 5), and a before-and-after for the owner when asked to show it ([compare](#show-before-and-after)).

## 1. Name the reference class

Look the view kind up in [the reference classes](#reference-classes). Write down the class and the
*switcher*: a person who used an app of that class daily and opens this view for the first time.
Every later judgement is made from the switcher's seat.

Done when the class and the five jobs it lists are written at the top of the judgement.

## 2. Inventory the view as it is

Read the view's code and, where a running app is available, use the view with real data. List every
action a person can take and every piece of state the view remembers, each with `file:line`.
Inventory before judging: a feature that exists but is hard to find is a UX gap, not a missing one.
Reading this closely turns up defects; note each as a bug, apart from the gaps.

Done when every control, gesture, shortcut, empty state and saved setting of the view is on the list.

## 3. Judge it as a standalone app

Four passes, all from the switcher's seat:

- **Jobs.** Walk the class's five jobs in the view. For each: how it is done today, how many
  actions it takes, and a verdict (`good`, `awkward`, `impossible`).
- **Table stakes.** List what every serious app of the class offers (aim for 12 to 20 rows). Mark
  each `present`, `partial` or `missing`, with the inventory evidence. Table stakes are what the
  switcher assumes without asking; a delighter one app is famous for is not a table stake.
- **Staples.** Six things every reference class expects, whatever the view. Give each a
  table-stakes row: dates say when they are late or due today; the view totals what it shows
  (counts, sums, progress); what the person set (a filter, a collapsed group, a chosen mode) is
  still there after a reload; every edit can be undone; there is a way to narrow or find within
  the view; and every action works by keyboard and on a phone.
- **First five minutes.** What would the switcher try and fail at, or not find? These are the UX
  issues: hidden actions, dead ends, missing feedback, wasted space.

Done when every job has a verdict, every table-stakes row has a status with evidence, and each UX
issue names where it happens.

The **score** is the five job verdicts added up: `good` 2, `awkward` 1, `impossible` 0.

## 4. Rank the gaps and write the judgement

Score each gap on three things and keep the ones that are high on the first two:

- **Value**: how often one person would use it in the class's five jobs.
- **Fit**: `fits` when it is drawn from what Nix already stores (items, their properties, the tree,
  links, files, the view's saved configuration); `needs-api` when it needs a new stored field or
  route; `out` when it belongs to [what Nix leaves out](#what-nix-leaves-out).
- **Cost**: `S`, `M` or `L`.

Pick the **enrichments**: the three to five highest-value gaps that fit, smallest first among
equals. Each one lets the switcher do a job they could not, or halves the actions of an awkward
one. Everything else worth having goes on a later list with its reason.

A gap that sits in code several views share (the card's field summary, the toolbar, the selection
tray, a field control) is built there, so every view that uses it gains it. Say so in its `why`.

Write the judgement in the shape of [judgement.json](#judgementjson). Done when every enrichment
names the job it serves and every `missing` table stake is either an enrichment, on the later list,
or `out` with a reason.

## 5. Build the enrichments

Build only the picked enrichments, in the view's own code and patterns. `nix-interaction-principles`
governs how each one looks and behaves, including its rule of one visible control per action: an
enrichment arrives as a control the switcher can see, with a keyboard shortcut only where the
reference class makes one a reflex (Tab to indent in an outliner, arrow keys in a grid).
`nix-add-operation` applies to any `needs-api` item. Every action the view offered before still
exists afterwards.

Done when each enrichment works at phone, tablet and desktop widths, has a test, and the judgement's
`inAfter` flags say what was built.

## Show before and after

When the owner wants to see an enrichment before it is built into the app, make two standalone
prototypes of the view, today's and the enriched one, and put them side by side in the compare app.
[`compare/BRIEF.md`](compare/BRIEF.md) is the brief for one view; hand it to one subagent per view.
Then, from the repo root:

- `python3 dev-skills/nix-enrich/compare/build_compare.py` builds `.local/enrich/index.html`: each
  view's before and after at phone, tablet and full width, its judgement underneath, and the
  owner's call on every enrichment (Build it, Not now, Never), copied out as JSON.
- `node dev-skills/nix-enrich/compare/check.mjs` opens every prototype headless and reports script
  errors, horizontal overflow and empty pages, and saves a screenshot of each to `.local/enrich/shots`.

Done when the check is clean, you have looked at the screenshots, and the owner has the page.

## Reference classes

| View kind | Reference class | The five jobs |
| --- | --- | --- |
| `list` | Task and record lists | scan; sort and filter; edit a field in place; add an item; act on several at once |
| `board` | Project boards (kanban) | see work by stage; move a card; add a card in a column; see who, when and how urgent on the card; limit or collapse a column |
| `calendar` | Calendar apps | see a day, week or month; create an event by clicking or dragging; move and resize; jump to a date; tell kinds of event apart |
| `timeline` | Gantt and roadmap tools | see spans over time; drag to reschedule and resize; zoom; see today and what is late; order and group rows |
| `gallery` | Visual catalogues | browse by picture; change card size; open and preview; sort and filter; pick a cover |
| `sheet` | Spreadsheets | select cells and ranges; type and fill; copy and paste; sort, filter and total a column; resize and freeze |
| `form` | Data entry forms | fill fields fast by keyboard; see what is required and wrong; submit and enter another; see what was submitted |
| `interactive_form` | Survey and form builders | answer page by page; see progress; branch on an answer; review before sending; share and collect responses |
| `query` | Saved searches and smart lists | define rules; see the matches update; save and name it; sort and group the results; act on a result in place |
| `chart` | Charts and dashboards | pick a chart type; choose what is measured and grouped; read exact values; filter and drill into a bar; export or share |
| `checklist` | To-do apps | add fast; tick off; reorder; see progress; hide or clear what is done |
| `matrix` | Prioritisation grids | place an item in a cell; move it between cells; see the load of each cell; add straight into a cell; relabel the axes |
| `outline` | Outliners | add a line; indent and outdent; reorder; collapse and expand; zoom into a branch |
| `properties` | Record detail and inspectors | read every field of one record; edit in place; move to the next record; see empty fields; add a field |
| `chat` | Messaging apps | read the thread; send; tell who said what and when; find an earlier message; act on a message |
| `custom` | Dashboards and internal tools | see the key numbers; act from the dashboard; refresh; rearrange; trust where a number came from |
| `graph` | Knowledge graph tools | see how things connect; focus on one node; filter by type; find a node; open and link from the graph |
| `habit_tracker` | Habit apps | check in today; see the streak; see the week and month; fix a missed day; add and schedule a habit |
| `drive` | File managers | browse folders; upload; preview; rename, move and delete; sort, search and switch list and grid |

## What Nix leaves out

Nix is one person's life-OS, shared with a few people at most. A gap is `out` when closing it needs
any of these, whatever the reference class offers:

- An integration with a named outside product. Generic import, export and links stay in.
- Relation properties between items. Links and the tree are the connections Nix has.
- Team administration: roles per column, approval chains, sprint and velocity reporting, time sheets.
- A second way to do something the view already does well.

## judgement.json

```json
{
  "kind": "board",
  "referenceClass": "Project boards (kanban)",
  "switcher": "Someone who ran their projects in a kanban app every day",
  "jobs": [{ "job": "move a card", "today": "drag, or the card menu's Move to", "actions": 1, "verdict": "good" }],
  "tableStakes": [{ "feature": "Add a card at the foot of a column", "status": "present", "evidence": "board-column.tsx:88" }],
  "uxIssues": [{ "issue": "A collapsed column forgets its state on reload", "where": "board-view.tsx:140", "severity": "medium" }],
  "enrichments": [{ "title": "Column card counts and limits", "job": "limit or collapse a column", "why": "...", "fit": "fits", "cost": "S", "inAfter": true }],
  "later": [{ "feature": "Swimlanes", "fit": "fits", "cost": "L", "reason": "..." }],
  "out": [{ "feature": "Sprint velocity chart", "reason": "team administration" }],
  "bugs": [{ "bug": "Field edits on a card push no undo entry, moves do", "where": "board-card.tsx:212" }],
  "score": { "before": 6, "after": 8 }
}
```

`status` is `present`, `partial` or `missing`; `verdict` is `good`, `awkward` or `impossible`;
`severity` is `high`, `medium` or `low`; `score` is the job verdicts added up, before and after the
enrichments. The compare app also reads `title`, `summary` and an `id` on each enrichment.
