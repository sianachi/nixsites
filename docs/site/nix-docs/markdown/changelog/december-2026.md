# December 2026

# December 2026

## 1.0.0-rc.2

Nix checks for updates automatically while you work. Each workspace tab waits for your edits to sync before it reloads. If you have an unsaved draft, save or discard it first. If your version still shows the old update prompt, the next visit to your workspace uses the new version once it has downloaded.

On iPhone, the workspace selector and the buttons beside it stay sharp when you launch Nix from the Home Screen.

Both installers follow the latest GitHub release, including release candidates. A numbered release candidate also updates the `latest` tag on all three images. Use `--version <tag>` to pin a release. If you are upgrading from before RC1, read the breaking changes below first.

## 1.0.0-rc.1

Nix v1.0.0-rc.1 is a full GitHub release. Run `deploy/install.sh` without `--version` to install the latest release, including release candidates. Back up your installation and review the breaking changes below before upgrading.

### Before you upgrade

- **Breaking:** Smart lists and their pinned shortcuts are retired. Copy any saved filters you need first. Replace `nixctl query <itemId> --view` with `nixctl query --workspace <id> --filter ...`. API clients should use `POST /api/v1/workspaces/{workspaceId}/query` in place of `GET /api/v1/items/{itemId}/query`.
- **Breaking:** Workspace Templates, their API, CLI and MCP commands, and installation presets are retired. Apply any templates you still need before upgrading. Existing items remain. Pending template work stops and affected automations are disabled. Review your rules and switch scripts to ordinary item and view creation.

### What to try

- Start with an editable picnic note in the [demo](https://nixsites.com/demo). Ask the simulated pet to turn your plans into a checklist and a board. Reset the demo to try again.
- Take the workspace tour, customize your layout or skip ahead. You can restart the tour from your profile.
- Preview a list, board or tracker while you set it up. In Item settings, review fields and saved views together, preview the effect of changes and choose the default view.
- Try the updated board, calendar, gallery and timeline. The same field options keep their colours across views.

Keyboard Undo now works while a checklist box has focus. If an edit conflicts with a field migration, the API returns HTTP 409 so the client can reload and retry.

## 0.9.0

Released 22 December 2026. Several entries are marked **Breaking**: read them before upgrading, and see [Upgrades](nix://item/01a130b0-16c2-776e-89d2-b80f0e28db40) for the steps.

### Before you upgrade

- **Breaking:** Core now serves the web app and is the public entry point, and a default install runs four containers. If you run your own proxy or tunnel, point it at `nix-api:8090` instead of `nix-web`, and send the hostnames of published sites straight to the sites service.
- **Breaking:** Sites on S3 storage need their own bucket and a read-only key, `NIX_SITES_READ_ACCESS_KEY` and `NIX_SITES_READ_SECRET_KEY`. The installer sets this up for you.
- **Breaking:** releases publish three images: `api`, `collab` and `release-tools`. Remote MCP and Sites are off on a new install until you turn them on.
- **Breaking:** the iOS, Android and desktop apps are gone, with their offline copy. Open each app and let it sync before you upgrade, because edits that have not reached the server are lost. Use the web app, which you can install from the browser.
- **Breaking:** pets no longer connect to outside services over MCP or browse websites with your sign-in. Saved connections and their credentials are deleted by the upgrade. Pets can still search the web and read public pages.
- **Breaking:** Zitadel is no longer supported in any form, and upgrades no longer clean up services from 0.7 or earlier. Such an install must upgrade to 0.8.1 first.
- **Breaking:** `nixctl pet eval` runs from a checkout of Nix, and `nixctl stress` is removed.

### Every view reworked

- Due dates say when they are late, due today or due soon, in every view that shows one.
- List has quick filters with counts, typed quick add (`!high @Ada #work due:tomorrow`) and bulk changes. Board cards show priority and owner, can be ticked done, and columns fold away.
- Calendar can colour by a field, create by dragging across empty time, and shows a line at the current time. Timeline has a today line, a late count and grouped rows.
- The spreadsheet view selects a range and shows its sum, average, minimum, maximum and count, with a menu on each column.
- Gallery and Drive have quick look. Outline zooms into a branch and has find. Matrix shows totals and can swap its axes. Habit tracker shows streaks and a Month screen.
- Charts are grouped, measured and ordered in the chart itself, and can be copied or downloaded as CSV. The graph view lists what the selected item links to.
- Interactive forms have a review step before sending, a Responses tab and CSV copy.
- Moving items, field edits on cards and date edits can be undone, and view settings that used to reset on reload are kept.

### Finding your way

- Homebase brings your last item, daily actions and recent work together. One Explorer holds navigation, pinned items and the workspace tree on phone, tablet and desktop, and Arrange sidebar changes their order.
- Preferences has direct controls for theme, sidebar shortcuts and tools in place of layout presets.
- Notes use one writing toolbar on every screen size. Move it to any side of the note.
- Notes, spreadsheets and workspaces open with fewer requests.

### AI

- The Companion is now called AI across the app: Settings > AI, Ask AI. Pets keep their name.
- Set up AI on your first visit or later: pick a pet by its portrait, choose Claude or OpenRouter, and choose a chat model.
- In a chat you can find text, copy, edit and resend your own messages, and pick a suggested follow-up.
- Over MCP, `edit_note` changes one part of a note, `update_view` changes one setting of a view, and saved items come back with a link.

### Running Nix

- Files can be kept in plain filesystem volumes instead of S3 (`NIX_STORAGE_PROVIDER=local` on a first install). A copier moves an existing store and checks every file.
- Compose backups include local files, published sites, signing keys and certificates.

### Fixed

- Open notes, canvases and spreadsheets no longer disconnect about every ten minutes, and the editor notices a dead connection and reconnects.
- Signing out clears more of what the browser remembered, so the next person on that browser starts fresh.

### Security

- One connection could exhaust the collaboration service's memory without signing in. This is fixed; upgrade if your install is reachable from the internet.
- Edits sent after a person's access to a note has ended are ignored at once.
- Two owners can no longer remove each other at the same moment and leave a workspace without an owner.
- Two unused database functions that could read any tenant's search index are dropped.
- Sharing, invitation, role, access token and recovery changes are written to the audit log.
- Pets no longer see the names of withheld calendars, pages or folders in a few lists.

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

