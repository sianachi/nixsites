# December 2026

# December 2026

## 0.8.1

Released 6 December 2026. Fixes for the one-line installs; nothing changes on an install that is already running.

- The Kubernetes install (`install.sh --kubernetes`) deploys again. It used to stop before deploying anything, and clusters with ingress-nginx refused its ingress. `verify.sh` can now check a `http://nix.localhost` try-out.
- On the `http://nix.localhost` try-out, uploading files in the web app works, and `nixctl` accepts that address.
- The `Logs:` command the Docker installer prints works.
- `nixctl` finds note bodies on an installed Nix without `--collab-url`.

## 0.8.0

Released 5 December 2026. Core and the companion are upgraded together. Several entries are marked **Breaking**: read them before upgrading.

### Graph views

- Graph is a view you can add to any item. It draws everything inside the item and the links between those items, and can also show items one link outside.
- Drag a note to place it; it stays where you put it. Unpin a note from its menu, or reset the layout in the view's settings.
- Drag from a note's link handle to another note to link them. The link is a real reference between the two items. A line you drew can be removed from the graph; a line that comes from a note's text says so and offers to open the note.
- Add a note from the graph with the Add note button, by double-clicking empty space, or by dragging a link out to empty space, which creates the note and links it.
- The workspace graph draws references as dashed lines beside the links found in note text.
- A pet can read a graph, add or remove links through the usual approval, and add a graph view.

### Adding things

- Add view opens a searchable list of view types with a line about each. Search knows other words for a view: "kanban" finds Board. Asking the companion to suggest views is its own button.
- The new structured note dialog has the same search across layouts, other kinds of item and your templates. Ask companion is a separate step in that dialog.
- Every row in the explorer has a + that adds a note inside that item and lets you name it in place. Ctrl/Cmd+Alt+N does the same for the focused row.

### Security

- **Breaking:** using a reset link now removes every other way into the account: other passkeys and security keys, the authenticator app, all access tokens and every session. After a reset, add passkeys and the authenticator again in Settings > Security, make new access tokens and reconnect connected apps.
- An item inside a locked folder is withheld until the lock is opened, wherever it would appear: lists, search, references, bookmarks, the graph. Opening a link to such an item asks for the folder's password.
- Withholding an item from pets now covers everything inside it.
- A pet no longer sees the titles of withheld items through reference lists.
- A chat moved or imported into another workspace drops its sources from other workspaces; add them again to confirm.
- A chat that draws on another workspace says that people who can read the chat will see answers drawn from it, and asks you to confirm.
- Pets cannot create public links, purge items, delete a workspace, or change members and sharing. A person's own access token still can, within its scope.
- A routine's unattended write that would store a link to another site waits for your approval.

### Import and export

- Import takes HTML, RTF, OpenDocument Text, EPUB, CSV, TSV, JSON, Jupyter notebooks and OPML, from the Import dialog, `nixctl import` and MCP. An EPUB becomes one note per chapter. Plain-text and code files come in as text. Nothing is fetched from the network, and scripts and embedded frames are dropped.
- PDF and Word exports have a Page setup: 17 named page sizes or a custom size, orientation, margins, font family, font size, line height, and switches for the title, properties and page numbers. PDF has a table of contents with real page numbers. The options are also flags on `nixctl export`.

### Writing and views

- Notes have headings 4 to 6, superscript and subscript. Markdown keeps underline, highlight, superscript, subscript, footnotes and six heading levels in both directions.
- The drive view has search and saved filters. The matrix and properties views let you select several items to move or delete together.
- A Link item points at any item you can read. A Properties view shows each subitem as a card of editable fields.
- My Day is a personal dashboard with a catalogue of widgets, which can be dragged into order and resized.

### Companion

- **Breaking:** pets run only on a Claude or OpenRouter key. ChatGPT sign-ins and OpenAI API keys are gone. Add a key in Settings > Companion after upgrading.
- You can keep up to five pets, and address several in one message or in a group chat. Tick Discuss to have them respond to each other.
- Settings > Companion shows what your pets used and takes an optional monthly limit in US dollars.
- Messages are items: post one under any item, address people, pets and agent tokens with `@`, and your pets reply in the thread.
- Pets can follow skills, search the web and read pages when a workspace allows it, find text inside uploaded PDF, Word, text and Markdown files, and plan your day.
- A routine can start when a date arrives, a property changes, an item is created, a comment is added, a file is uploaded or a message arrives. A run started this way always waits for your review.

### Calendar

- The Calendar page can show every workspace you belong to in one read-only agenda, and Settings > Calendars can make a private feed link to subscribe to in another calendar app.
- Calendar sync keeps each event's guests and meeting link for pets and API clients to read.

## Properties

- date: 2026-12-01
- tags: import; export; pets; editor; views; calendar
- title: December 2026

## Fields

### Date

- aggregate: Unset
- expression: Unset
- key: date
- label: Date
- options: 
- required: false
- source: Unset
- type: date

### Tags

- aggregate: Unset
- expression: Unset
- key: tags
- label: Tags
- options: automations; calendar; charts; cli; deploy; editor; export; files; finance; formulas; habits; import; locks; offline; pets; pwa; reminders; sites; templates; views
- required: false
- source: Unset
- type: multi\_select

