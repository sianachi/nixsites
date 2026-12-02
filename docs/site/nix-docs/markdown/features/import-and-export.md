# Import and export

Nix is designed so that leaving is cheap. Everything you put in can come out, and any format that cannot carry something tells you before you export.

## Import

Open **Import** on the rail, or use `nixctl import`. Nix accepts:

| Source | Result |
| --- | --- |
| Markdown files and folders | Editable notes; folders keep their hierarchy, and non-hidden attachments come along |
| An Obsidian vault | Notes, folders and attachments, imported once |
| Word documents (DOCX) | Editable notes, with the original file kept as a child |
| PDF | Editable notes from the text, with the original kept as a child |
| HTML, RTF, OpenDocument Text (.odt), CSV, TSV, JSON, Jupyter notebooks (.ipynb) and OPML | Editable notes, with the original file kept beside each |
| EPUB | One note per chapter under a note named after the book. Books protected by DRM are refused |
| UTF-8 text and code files | Editable notes. Plain-text formats such as Org, reStructuredText, LaTeX, AsciiDoc, YAML and subtitles come in as text |
| Nix archives (.nix) | The archived items, bodies, properties and views |

Every import shows a preview first. Markdown imports report links that could not be resolved, images that could not be found and formatting that has no equivalent. Obsidian embeds that cannot be resolved are kept as text and listed. Worker-backed imports of documents and archives can be inspected, committed or cancelled by ID, and carry on if your browser disconnects. PDF text is extracted; scanned pages are not read with OCR. Nothing is fetched from the network during an import, scripts and embedded frames are dropped, and size, nesting and image limits apply. Legacy `.doc`, `.pages` and `.wps` files are refused with a hint to save as DOCX, ODT or RTF. Imports are available from the Import dialog, `nixctl import` and the MCP `import_document` tool.

```sh
nixctl import ./vault --workspace <workspace-id> --dry-run
nixctl import ./vault --workspace <workspace-id> --parent <item-id>
```

## Export

Export a single document or a whole subtree from the editor's export menu or with `nixctl export`.

| Format | Best for |
| --- | --- |
| .nix | A lossless archive of items, bodies, properties, views and files that Nix can import again |
| Markdown | Plain text you can read and edit anywhere. Underline, highlight, superscript, subscript, footnotes and six heading levels survive a round trip |
| PDF | Reading and printing, with a table of contents that carries real page numbers and a wider inner margin for binding |
| Word (DOCX) | Editing in a word processor |

### Page setup

PDF and Word exports have a Page setup: 17 named page sizes (A3 to A6, B4, B5, Letter, Legal, Tabloid, Executive, Statement and the book trims 5x8, 5.25x8, 5.5x8.5, 6x9, 7x10, 8.5x11) or a custom width and height, portrait or landscape, narrow, normal, wide or custom margins, a sans, serif or monospace font, font size and line height, and switches for the title, the Properties section and page numbers. The same options are flags on `nixctl export` and `nixctl note export` and inputs of the MCP export tool.

Exports draw an item's views into the document, so a board or a calendar appears as it does in Nix. Before you export, Nix lists anything the chosen format cannot represent.

```sh
nixctl export <item-id> --format nix --scope subtree -o projects.nix
nixctl export <item-id> --format md -o note.md
```

A `.nix` archive is a portable copy of your content, not a database backup. For instance backups, see [Backups](nix://item/01a130b0-1468-74cc-ac27-9468e85f46ff).

## Properties

- title: Import and export

