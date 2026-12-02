# December 2026

# December 2026

## Since 0.7.0

These changes are on `main` and will be in the next version. The November entry lists the earlier ones.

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

