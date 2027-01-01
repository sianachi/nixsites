# Changelog

All notable changes to Nix are recorded here. The format follows Keep a Changelog and the project
follows semantic versioning (`0.x` pre-1.0).

## Unreleased

### Changed

- Try a product launch, a weekend away or a quieter week on the homepage. Edit or import notes, assign tasks, sketch, preview a site and review suggestions with a simulated companion. Download the project or continue in the demo with your pages, tasks and comments.
- The Nixsites homepage opens with “Welcome to YOUR workspace” and pairs the workspace preview with an interactive launch checklist. Try tasks with Pip and undo changes without signing in.

### Fixed

- Screen readers announce “Welcome to YOUR workspace” separately from the button to choose a companion.

## 1.0.0-rc.3 - 2027-01-01

### Added

- Choose from 19 new blob companions with adjustable colours and 19 human companions with distinct outfits. Both groups blink, wave, listen, think, write, wait for approval, speak, celebrate and react to errors. Switch between animals, blobs and humans with the new icons in Preferences and Settings. Preview companions before choosing one, hover or focus for a greeting, or pause the animations.
- Review all the views in a proposed setup. The approval and decline buttons come before editing and feedback controls. When editing a row in a saved view, compare the current and proposed values before approving in chat or during a call. Chat and call previews include the current values of the fields being changed, including an existing reminder when you cancel it.
- Use Ask companion on a note to inspect its saved views in chat or during a call. The note stays read-only until you choose Approved edits. A row must still belong to that note and match the saved view when you approve the change. Removing the view chip keeps the conversation on that note.
- Review the destination, schedule, time zone and actions before approving an automation. For background tasks you can check the instructions, sources, access to item text, permitted changes and websites. The full request stays available for review.
- Share the saved view you’re looking at in chat or a call, including a default view opened without a link. The removable page chip shows the view name. Temporary filters stay in the browser.
- Find the right MCP tools by a page name or a request such as “Open Calendar”, “Rename a saved view” or “Move a calendar event”.
- Get links to Homebase, My Day, Calendar, Companion activity and other workspace pages from chat or MCP. Calls can open these destinations directly, with Trash reserved for a person to open and Daily notes reviewed before opening. Deploy Core and the companion together for the updated tool catalog and selected view support.
- Open a saved view from a companion reply. Links to individual calendar events open on the event’s current date when the row is visible. During a call you can ask to open a uniquely named event in the current calendar. When editing a row in a named view, the companion can check the row against the saved filters at review and again before saving. MCP clients get the same abilities through `read_view`, `workspace_link` and the `view` argument of `set_item_properties`.
- Core checks a reviewed property edit again when saving. If the row moved, someone changed it or the saved view changed, refresh and review the new state.
- Ask about available working times and automation schedules during calls. Nix checks the items involved before sharing the result. Suggestions account for visible timed events only. A calendar free-time query can request the contributing item IDs with `includeSourceIds=true` for a complete result of up to 25 sources.
- See how many records a companion batch saved and which rows failed. When an import stops, chat, calls and plans distinguish a row that might already exist from a saved row with unconfirmed text. Check those rows before resuming. Nix also reports which rows it never attempted.
- Check a repeating task’s saved schedule through MCP or a call. The companion flags invalid end dates and weekdays on nonweekly schedules before saving.
- Run 200 scenarios through chat, call and MCP tools with `node --experimental-strip-types apps/cli/src/dev.ts pet eval --suite tools`. Use `--suite agents` with `--max-usd` for budgeted OpenAI chat tests in an empty local shared workspace. On a fresh local test account, `--use-openai-key` reads `OPENAI_API_KEY` and `--use-test-key` reads `OPENAI_API_KEY_FOR_TEST`. Choose one. The runner removes the temporary key when finished.
- Compare first and latest scores, retries, safety stops and spending with `--dry-run --results <file>`. Traces identify missed checks and rejected actions without saving arguments or answers. The evaluator checks the saved rows and values after a conversion, reads a disabled schedule back by ID and verifies counts after the last import batch. Scripted checks distinguish setup and cleanup errors from action failures.
- Assign a discussion, set a due date, acknowledge it or create a linked task. Open the collaboration inbox from Notifications to reply, snooze, mark work done and find review requests, mentions and followed conversations. A note can show who changed it since your last visit, with links to discussions and decisions. Site roots record successful publications, rollbacks and unpublishing.
- Use Review & share to invite workspace members, request review of a saved version, compare revisions and record a decision. An active review holds Sites publishing until all requested reviewers approve the current version of each included page. Owners can withdraw the requirement. Signed-in users can request access and owners can invite them with a chosen workspace role.
- Share your presence status or follow a teammate’s viewport in a note, sheet or canvas. Ask a companion for a summary of visible activity. A summary leaves your inbox and visit history unchanged. Set an expiry when sharing a public link.
- Ask your companion to press supported visible controls, open menus and select options during a workspace call. In Call options or Settings → AI → Calls, let the companion ask for approval in its OpenAI call voice and answer with a spoken code. Choose “Allow everything without asking” to share verified reads and apply eligible changes automatically for this companion and workspace on this device. Requests requiring manual review are skipped.
- During a companion call with workspace access, open a note by title or switch views by voice. Try “Open Projects in board view” or “Switch to Document.”
- Choose OpenAI alongside Claude and OpenRouter for companion chat. In Settings → AI, switch between Chat, Calls, Memory and Usage. One personal OpenAI key covers both chat and voice. Setup selects your only saved provider automatically. Save a new key with your companion settings or discard unsaved edits.
- Call your companion from a simplified screen with the companion and call button. Adjust the time limit in Settings → AI → Calls. Share your camera or screen and request workspace actions with the same tools and approval controls as chat. Send spoken requests to a chat draft from the full or minimized call. Review plans, skills, canvas edits and apps while you talk. Nix uses the only available call key or remembers the one you chose on this device. Choose what to keep after each call. App updates wait for calls to finish. Operators can enable calls after upgrading Core and Companion and applying the CompanionCalls and RestoreOpenAiProvider migrations. Downgrades stop if the older schema cannot preserve your call records, provider settings or usage.
- Turn a chat message into a task or note after reviewing the text and destination. An optional link opens the original for people with access. Bookmark messages or set personal reminders, then find both in Bookmarks.
- Open Chats alongside your work with the header button or Ctrl/Command + Alt/Option + M. On phones, Chats opens full screen. Switch between the panel and the full page with drafts and pending attachments intact in the current workspace session.
- Select Send to chat from an item menu to prepare a link in a private conversation. Sharing a link leaves item permissions unchanged. Start a direct conversation from a group, a message avatar or the workspace member list.
- Everyone in a private group can see the owner, people and companions, mute the group, and leave it. Owners can transfer ownership, hand over and leave together, or close the group as its last person. Personal companions do not transfer.
- Group chats can include workspace members, companions or both. Group owners can change participants from group details. Group messages notify the other people in the group and appear once in the unread list. Existing workspace and item permissions still apply.
- Chats supports private direct conversations with workspace members, including attachments, links, unread messages and notifications. Direct messages, AI groups and companion conversations share a searchable chat list, colour-coded avatars and a composer that stays in view. On phones, each chat opens full screen.

### Changed

- The companion chat looks the same in the side panel and on its own page. Finished look-ups fold into one line, one "Using" control shows and changes what the companion can see, and job options and the chat model are behind the + button
- Undo a companion's property change from the chat while it stays open, and pick next steps that fit its latest reply
- **Breaking:** MCP tools that trash or replace something, change sharing, roles, invitations, protection, expiry or file version states, remove a view, unlink a calendar, or change or run an automation now need `confirm: true`, whether called directly or through `run_nix_action`. This includes `trash_item`. Ordinary edits still save in one call.
- **Breaking:** `add_view` over MCP takes `workspaceId`, `itemId` and a `spec` with fields and up to four views, checked before anything is written. It no longer takes a raw `view`. To store a raw view, run `SetContainerViews` with `run_nix_action`.
- **Breaking:** `list_items` over MCP returns each item’s id, title, type, parent, properties, last change and whether it has children. Use `get_item` for its settings and protections.
- MCP tools now say whether they only read, so clients that ask before risky tools need not ask before a search. The server also sends short instructions when a client connects.
- `find_nix_action` answers a tool’s exact name with that tool alone. Other searches give the input of the best match and one line for each alternative, and no longer repeat a tool as a raw operation.
- MCP errors about locked items or an unconfirmed save say what to do next. When Nix refuses a change, the reason reaches the client.
- **Breaking:** Access tokens can no longer change companion settings, which hold the spending limit, saved memories and approval choices. Change them in Settings. Tokens with the read scope can still read them.
- MCP gains `open_daily_note`, `find_free_time`, `summarize_items`, `export_items` and `publish_site`. Publishing a site needs `confirm: true`.
- The remote MCP server answers an expired or revoked access token with 401 instead of 503, so clients can ask you to sign in again.
- MCP gains `read_view`, `workspace_link`, `read_calendar`, `search_note`, `create_structured`, `create_entries`, `add_fields`, `edit_fields`, `edit_form`, `set_recurrence` and `complete_task`, with the same checks as the companion. `search_items` takes a `workspaceId` and then also returns matching passages, `get_item` returns a link, and `set_item_properties` takes a reminder with a named time zone.
- Dialogs, menus and popovers share one quiet tint, and in dark mode they are lighter than the page instead of darker. The sidebar has a soft sheen from the top, My Day widgets are tinted like view panels, and a habit's row colour covers the whole row. Timeline and artifacts sit on the same tinted panel, the companion chat uses the dialog tint, and Habits switches between Day, Week, Month and Insights like other views.
- Board, Gallery and Matrix cards show choices as neutral fills, with high priority in stronger type. Priority is a flag when the card does not list it. Finished items have a quieter title and, on a board, a tick filled with the column's colour, and are no longer marked overdue. Titles line up with the fields below, and secondary actions appear on hover or focus and stay visible on touch.
- Dark cards in Board, Gallery and Matrix take a little of their group's colour. Matrix cards no longer repeat the cell's coloured edge, List shows a coloured dot beside the status, and the current view tab uses the same blue as the Explorer. Calendar colours items by status until you choose another property or Nothing.
- Nix uses “companion” across the picker, chat, settings, notifications and help. Existing names, colours, conversations and links still work.
- Scripted agent checks pace fixture writes using the local Core setting `Nix__RateLimits__WritesPerMinute` when supplied. Paid tests keep the default pace and recheck the account before retrying cleanup after a rate refusal.
- Give a named time zone for one-time reminders, such as `2027-06-01T09:00[Europe/London]`. The companion checks the current reminder, calculates its offset and asks about skipped or repeated hours. Use `null` to cancel. The companion also accounts for daylight saving changes when moving calendar events.
- Chat, call and MCP share guidance on checking saved views, locating a row and resuming an import. When converting a table or CSV in a note, the companion can add fields, a view and child rows to that note while keeping its original text. Calls use sheet views for tables.
- Chat receives a short confirmation after saving a view, editing a property or saving an automation. It can verify the result without receiving unrelated field values, automation instructions or error history.
- Agent tests wait for new chat activity and verify metered usage as soon as a turn finishes. After changing scenarios, grading or tools, review `--dry-run` and use `--accept-suite-change` to start the revised suite. Scores carry over only for matching suites. Earlier attempts still count toward the budget, including the most expensive attempt when reserving for a retry.
- The collaboration inbox puts requests, deadlines and replies together. Comments, Review & share and Catch up now open in the same Item settings dialog on desktop and mobile. Switching between the tools preserves pending field edits. Review & share opens the existing public link controls for eligible notes and offers workspace invitations only where allowed. For pending requests in a closed workspace, managers can still decline from the inbox. Unsent review notes stay with the current review while you check discussions, send a link or record a decision.
- **Breaking:** Back up the database and apply the PublicLinkExpiry and CollaborationWorkflow migrations before starting the new services. Upgrade every Core instance before issuing timed links or relying on review checks. Older instances do not enforce either. Before reverting Core, revoke timed links and pause publishing. Rolling back the migrations revokes timed links and removes collaboration activity, approvals, access requests and personal inbox state. Existing comments, tasks and memberships remain.
- The README now covers the Nixsites v1 release candidate, Docker installation, first administrator setup, and password changes.
- **Breaking:** Back up the database before upgrading. Older versions cannot preserve private group ownership changes. Rolling back after a transfer or closure requires restoring the pre-upgrade backup, which discards changes made since then.
- New chat offers AI conversation and Chat note only when AI is on and the active companion is connected. You can start a group with people even when AI is off.
- New group chats open over the current conversation, with a compact companion picker and expandable location and skill options.
- The landing page shows workspace previews from RC1 and includes a Buy me a coffee link in the footer.

### Removed

- Removed the Automations screen from Chats, the automation widget from My Day, and routine scheduling from the companion. Old bookmarks open Chats. Existing rules keep running and remain manageable through the API and `nixctl`.

### Fixed

- The list of page paths and the page count of a site cover only pages a reader can open. Files, theme files and kept paths are listed apart.
- A failed site theme template is explained to the site's managers with its file, line and reason.
- After a site is unpublished, asking to publish it again is described as putting it back online, not as a first publish.
- An open Site panel follows publishing done elsewhere, and Unpublish and Roll back stop when the live build has changed.
- A form shows a duplicate value beside the field by its name, and the message clears as soon as the value is corrected.
- Choosing an item in the Explorer on a phone no longer sometimes opens its tab while the previous item stays on screen.
- A `.nix` export of an item or branch inside another item can be imported again. Nested exports made before this fix also import, with the exported item at the top.
- `nixctl item create --idempotency-key` and `create_item` over MCP say the key is a UUID, and refuse anything else before sending the request.
- `nixctl calendar` prints `endProperty` and `endValue`, so a timed or multi-day entry keeps its end.
- Removing a habit check-in over MCP, and any other MCP action Nix answers without content, now returns a confirmation instead of “Invalid tools/call result”. Reads over MCP show a change as soon as it is saved, not the previous value.
- MCP tool search labels read-only matches and distinguishes reading a habit’s status from changing it.
- Testing a disabled automation now tells you when conditions were skipped. Use `nixctl automations test <ruleId> --simulate-disabled` or `simulateDisabled` with MCP or the API to preview a sample without enabling the rule or running any actions.
- Settings → API explains how to read, append to or replace a note body, with separate JSON examples and a warning about clearing existing content.
- On phones and desktops, the timeline late count opens the earliest overdue item’s group and focuses its entry, including rows beyond the visible window. Late labels use higher contrast on tinted bars.
- In a list, @name previews Owner text as unassigned. With an Assignee or member Owner field, choose a workspace member or keep the words in the title, including on the very first row. A refused save keeps the choice and returns focus to the title.
- The @ picker distinguishes people from items with the same name. Choosing an item creates a navigable item reference. Choosing a person keeps a member mention.
- Matrix moves report how many cards moved and how many stayed. Only failed cards remain selected for retry. Undo covers each successful batch.
- My Day skips hidden events before choosing the next meeting and looking up its join link.
- Submit a refused property edit again without retyping. After a successful save, leaving the field sends no duplicate request.
- Retry a checklist paste from the first line that failed. Each remaining line stays separate and editable. Adding a habit leaves the next name in place while the previous save finishes.
- Graphs tell you when a pin layout is only visible here and let you retry a temporary save failure.
- Rename opens for rows inside collapsed folders. If the save fails, the attempted title and explanation stay in the dialog for correction. Focus returns to the row on close. Renaming in the page header also preserves refused titles and offers Undo only after saving.
- Undo waits for the change to finish and offers Retry Undo on failure. Late replies to edits and moves no longer hide a newer row received during the request. After a partial restore or move, retry repeats only the remaining items. This includes restoring checklist lines, returning items to their original positions in Trash and reversing only the board cards that moved. Refused calendar changes, note moves, title suggestions, habit check-ins, discussion follows, message bookmarks and view settings can also be retried.
- Moving a timed meeting to another day keeps both ends and its duration. Resizing shows the new end time and Undo restores the previous end.
- Line, column and area charts plot negative values below zero. Stacked charts keep gains and losses separate. Missing observations leave gaps in companion charts and saved series. Tables and CSV exports distinguish missing sums from measured zeros. Pies explain when signed data can only be read in the table.
- Spreadsheet filters keep the original checkbox or tag values and say when any selected tag matches. Mixed selections show how many cells went into the sum and identify the contributing cells.
- Spreadsheet division keeps exact whole counts consistent across decimal units, so rounding up 2.1 divided by 0.3 gives seven cartons.
- Dragging a form page follows the insertion line in either direction. Dropping a page back in place leaves the order and Undo history alone.
- Public forms show when answers live only in the current tab and let you retry saving the draft. Review and receipts distinguish Yes, No and unanswered. For multi-select branches, Equals matches one choice alone and Contains matches it among other choices.
- Site approvals pair the requester with the site on phones, desktops and the decision dialog. Workspace invitations show the person’s email, selected role and workspace together before sending.
- Manage a saved interactive form’s live link in view settings or the designer. Revoke stops new reads and submissions immediately. Saving edits leaves the current link in place.
- Exporting This item excludes child rows from saved views. Preview direct children before exporting the subtree. The dialog explains how readable formats list canvas elements and Archive keeps the drawing editable.
- Site address suggestions and validation count hyphens toward the same 40-character storage limit.
- The file page shows the name and checksum of the version you are viewing. Select a version in File info to preview, stream or download that same version.
- Clearing a call summary leaves the new note blank. Undo checks the saved memory and its wording before removing it, then checks the result before reporting success.
- The unread filter waits for older pages. Mark read and Mark all read keep unread indicators until the server confirms the change and report failures. Retrying a notification restore leaves an already restored task alone.
- Unmuting an item leaves unsaved reminder settings in the form until you press Save.
- Retry unsaved chat-to-task or note details on the item already created. New edits block the retry so you can review them.
- Daily capture holds the draft if day settings fail and asks you to check the intended date after retrying.
- Markdown selections align with the text on touch screens. Tab indents selected lines without deleting text. Undo and Redo handle each indentation separately, even when the browser groups it with earlier typing. Vim substitutions requesting confirmation stop before any replacements.
- Editing a CSV or TSV keeps blank records and trailing empty fields, including rows of different widths. If the default version changes, unsaved edits stay on the version you opened while it remains available.
- MCP canvas edits and Undo check for newer changes to the affected shapes before saving.
- Open a named note version even after more edits were grouped into the same history row. Restore identifies the chosen revision and pauses if the compared note has changed.
- The All rollup shows Yes only when at least one child exists and every child answered Yes. A single No decides the result. Otherwise, unanswered children show as pending. Sources beyond the eight-field limit show Unavailable. In API responses, check `computed.$coverage` for incomplete counts or a null marker for skipped fields.
- After a partial list, spreadsheet or gallery edit, Undo restores only rows that saved. A refused edit leaves any newer value received during the request on screen. If some of those rows cannot be restored, Retry Undo repeats only the remaining work.
- Quick Forms save the focused answer when you use Ctrl+Enter or Command+Enter.
- Rejecting a suggested layout keeps later edits in the note and in exports. When the blocks no longer fit the former layout, the suggestion stays open for review.
- Trash shows full names, what each item is and when it was deleted, in one column on every screen. Bulk buttons appear once something is selected, and the page no longer says items are removed after a retention period, because nothing removes them automatically
- The Undo message now shows over Trash, Settings, Attachments and Workspaces instead of behind them
- The Check again button on the companion call screen is readable in light mode.
- The companion can find a row by ID or unique title even beyond the first 500 matches in a saved view. If two entries share a title, give a distinguishing value such as the owner or date. The same filters and permissions apply.
- Reopening a calendar link returns to the event’s current date, even after you move the event. Numeric filters on saved views now skip text that looks like a number, matching Core and the companion.
- Calls check every returned row before confirming an import or a task. An incomplete response prompts you to check the destination before retrying.
- You can cancel an unapproved plan after resetting its chat or restarting the companion worker if no step has started. Cancelling again leaves it closed. Missing results for steps that may have run still need review.
- Start, review and end a companion call from inside a note chat. The call controls stay in front of the note on phones and desktops.

- Screen readers and voice controls can distinguish “End call” from a calendar column named “End” while editing a view.
- When Past conversations is full, the companion keeps your current chat and workspace context, explains how to free a slot and waits for a successful reset before showing a new chat.
- Leaving a companion stream during navigation rolls back its open transaction without logging a failed commit.
- Trash loads beyond the first page of deleted items, including when several items were deleted at the same time.
- Companion activity now distinguishes an empty plan list from unavailable background jobs. Both offer a link back to companion chat.
- Call controls and approval buttons stay available when a desktop workspace dialog opens. Calls confirm the visible destination and no longer treat the note behind a dialog as the current item.

- Keyboard focus follows the selected tool between Item settings and the collaboration views. Opening an invitation or public link keeps focus inside the sharing dialog. Closing it returns focus to Share.
- Notes, spreadsheets and canvases keep their collaboration sessions live when the editor reconnects after a React effect replay. The reply field no longer covers task and decision forms in short windows.
- Undo a snooze or restore finished work from inside the notification inbox, including on phones.
- When editors split the same plain paragraph at the same position together, keep each line break and a single copy of the unchanged ending.
- Notes already open in another editor pick up changes to comments and suggestions without a page reload.
- Simultaneous replies now respect the existing 2,000-comment limit on a note. Notes that previously crossed it show every accepted reply. Writing a reply now loads only its own thread.
- Status messages such as “Link copied” now leave after three seconds instead of five and have a close button. They no longer stay open when the mouse rests on them after you click Undo. Ctrl/Command + Z still works after a message closes.
- During a call, ask to see the day, week or month on an open calendar without changing its saved settings. Short time slots keep the title and time readable and give the reschedule button more room.
- Companion calls use your local date and time zone for scheduling. New schedules support timed and all-day events together. Calls can edit the current note, add views, build lists with totals and comparison charts and move rows between board columns, including back to an earlier state. Calls follow your automatic read preference and leave approval prompts to Nix. You can turn off automatic access during a pending read without blocking the next request.
- Automatic updates wait for unsent messages, attachments and edits to chat forms, even when you close the chat panel with a draft.
- Group message notifications open the conversation in the current chat panel or in full Chats. Shared workspace links have readable previews in the inbox and conversation list.
- Expired direct message drafts now release unsent attachments even after inspection has cleaned up the original upload. Sent attachments stay available.

### Security

- **Breaking:** Back up PostgreSQL before applying migration `20270101100000_PersonalTableIsolation` and upgrade Core and the Node services together. Personal access tokens, browser sessions and saved canvas libraries are isolated by account. After a local password reset, reconnect push notifications, calendar feeds and companion peers. Rolling back the migration will not restore revoked credentials.
- Invitations require an active workspace and a sender who still owns it. A current owner can replace a stale invitation. Purging a folder keeps private groups available to their members, and a cross-workspace move stops when private items would be left behind.
- Archived workspaces stop serving public forms. A submission waits for pending archive or revocation changes. Item settings hide inaccessible items from callers who lack permission to edit them.
- In message threads, companions can follow links without a new approval only from the person’s own message or a completed web result. Withholding a message also hides its replies from companions. Internal content requests stop on redirects.
- Signing out or switching accounts clears unsent drafts on a shared browser. A late save from another tab stays tied to the original account. Anonymous form drafts last only in the current tab. Drafts saved without an account identifier by an earlier version may need to be entered again.
- Imports limit how many cells a table can expand to and how much output a document can produce. Sites render themes in a separate thread with a deadline. Malformed WebSocket requests are rejected, and IPv6 rate limits apply to each /64 network.
- Installers keep database passwords and service credentials out of command arguments. Updated production dependencies include fixes for reported vulnerabilities.
- Nix stops on redirects when checking a companion model or saving a provider key, including the shared OpenAI key for calls. This keeps the key at the configured Core address.
- Paid agent evaluations allow one runner per results file and check the connected worker for an active chat before each case. They leave unmatched archives alone and allow at most one disabled draft per automation case. After a refusal, unsafe request or unverified receipt, only verification reads are allowed for the rest of that case.
- Companion review now includes text inside lists, including links embedded in a view or a row’s property values. External links still require your approval when automatic changes are on.
- A companion approval applies only to the request you reviewed. If a chat provider reuses a tool identifier in a later message, Nix asks for a fresh decision and keeps old receipts separate.
- **Breaking:** MCP and companion actions can save background companion routines only as disabled drafts, including edits to an existing routine. Send `enabled: false` and use the API or CLI to enable the reviewed routine. Ordinary notification schedules are unchanged.
- **Breaking:** HTTP MCP servers without a public address now return relative item links to keep the internal Core address private. If your client needs absolute links, set `--public-url` or `NIX_MCP_PUBLIC_URL` to the public MCP URL. This also enables direct links to saved views, calendar events and workspace pages. Local stdio clients can pass `--public-url` when the web app and API have different origins.
- Group chats are private, including existing groups. Only current members with workspace access can read a group and its history. Leaving or being removed hides earlier message notifications, including for a former owner. Existing groups with only companions stay with their creator.

## 1.0.0-rc.2 - 2026-12-26

### Changed

- Release candidates are full GitHub releases and update the `latest` tag for all three GHCR images. Both installers select the latest release by default, including RCs. Use `--version <tag>` to pin a specific release.

### Fixed

- Nix now picks up new deployments automatically, even when an older app cannot open your workspace. Each tab waits for edits to sync and unsaved drafts to be saved or discarded before reloading.
- The workspace selector and top row of buttons stay sharp when you open Nix from the iPhone Home Screen. The header also leaves room for the status bar only once.

## 1.0.0-rc.1 - 2026-12-25

### Removed

- **Breaking:** Removed Smart lists, their pinned shortcuts, the saved query view kind and
  `GET /api/v1/items/{itemId}/query`. Before upgrading, copy any filters you need. Replace
  `nixctl query <itemId> --view` with `nixctl query --workspace <id> --filter ...` or use
  `POST /api/v1/workspaces/{workspaceId}/query` for each workspace. Existing items open to
  their document or a remaining view. My Day shortcuts can now open any workspace item.
- **Breaking:** Removed the workspace Templates library, its API endpoints, assistant actions,
  `nixctl` commands, MCP tools and installation presets. Before upgrading, apply any definitions
  you still need to create ordinary items. Replace scripts that use the removed commands and
  routes with item or view creation. Earlier items stay in place. Unfinished template jobs stop.

### Changed

- Links to nixsites.com now show a new social preview with the Nixsites folder, a checklist, a calendar and Pip.
- The demo starts with an editable picnic note. Write your own plans and ask the simulated pet to turn them into a checklist and a board, all within the tab. Reset demo restores the original note and restarts the walkthrough. The larger Product launch example is still in the Explorer.
- On your first workspace visit, you can take a tour, customize Nix or skip ahead. Choose **Take a tour** from your profile to replay the walkthrough without losing your edits.
- Creation and view setup now open in rounded dialogs over your workspace. Choose an illustrated layout, switch layouts as you name a collection and see the preview update. Closing the dialog returns you to your work.
- Settings now groups related controls and previews appearance changes. Import shows what each file and folder option brings in.
- In Item settings, review saved views and fields together, preview the items a new view will show and choose which view opens by default.
- Quick note opens with the title focused. Choose **New note** for illustrated list, board and habit tracker options, or **More options** for all creation tools. The dialog follows your palette in light and dark modes.
- Views use palette-aware headers, tinted groups and raised cards in light and dark mode. Board, List, Gallery, Calendar and Timeline share colours for the same field options.
- Set up a structured view on a new or existing item with controls and a live preview tailored to that view. On phones and tablets, switch between setup and preview without losing your selections.
- Manage fields and views together in Item settings. Review affected values and views, fix conflicts, apply related changes together and undo a saved change.
- Choose **Edit view settings** from a saved view’s menu to edit it without switching tabs or changing the default view.
- Release candidates can be prepared with `scripts/release-version.sh X.Y.Z-rc.N`. RC image tags are opt-in, so the `latest` image tag continues to point to a stable release.
- Published sites using the built-in docs layout have a new homepage with prominent search, a clearer page tree, and the Nixsites icon. Sharing a docs link shows an automatic preview with the page title and its published sections or headings.

### Fixed

- Site publishing retries interrupted uploads of immutable files within the original timeout.

- Keyboard Undo now works while a checklist box has focus.
- **Customize Nix** now pauses the demo walkthrough. Applying preferences or closing the dialog returns you to the same step, including when you replay the tour.
- Dropdown arrows are centered with room for long values in forms and table cells. Partially selected checkboxes now show a dash.
- Renaming an item or editing a property can no longer silently overwrite a concurrent field migration. A conflicting write returns HTTP 409 so the caller can reload the item before retrying.

## 0.9.0 - 2026-12-22

### Added

- Choose a chat model for your pet during setup or in Preferences. Load models with a new key before saving it, or use an existing connection. The demo shows sample models.
- Set up AI during your first visit or in Preferences. Pick a pet by its portrait, choose Claude or OpenRouter and decide whether to use AI while writing. New pets require an explicit provider choice. This step is optional.
- Due dates say when they are late, due today or due in the next three days, in every view that shows one. Done items show nothing.
- List: quick filter chips with counts, a totals line, typed quick add (`!high @Ada #work due:tomorrow`, with a preview of what it will set), and Set priority, Set due date and Mark done for the selection.
- Board: a priority dot and owner initials on cards, quick filters, columns that fold to a rail and stay folded, and a check on the card that marks it done.
- Calendar: colour by a field with a legend that hides and shows kinds, drag across empty time to create, a month picker on the heading, and a line at the current time.
- Timeline: a today line, late bars with a late count that jumps to the earliest, status and owner on bars, grouped rows, and Schedule on unscheduled items.
- Gallery: a card size switch, quick look with next and previous, grouping, and arrow-key movement between cards.
- Spreadsheet view: drag to select a range, sum, average, minimum, maximum and count of the selection, row numbers that select the row, and a column menu to sort, select, filter and hide.
- Quick form: keep a field's value for the next entry, submit with Ctrl/Cmd+Enter, "Add another like this", and Clear form.
- Interactive form: a review step before sending, a Responses tab with Copy as CSV, option pickers and a page flow strip for rules, and reordering and duplicating blocks and pages in the builder.
- Smart list: the rules shown in words with a live count and in-place editing, a done tick and reschedule on each row, and a tray of the rows you hid.
- Chart: Group by, Measure, order and Show values in the chart, plus Copy data and Download CSV.
- Checklist: a progress bar, Rename and Move up and down on each line, and a due-date chip.
- Matrix: counts and totals on rows and columns, named axes with Swap, and Move to cell for the selection.
- Outline: zoom into a branch, tick lines done with progress on branches, Expand all and Collapse all, and find.
- Properties view: undo for field edits, a filled count with Hide empty fields, and one card at a time.
- Chat view: find in conversation, day dividers, Copy and Edit and resend on your own messages, and follow-up suggestions that fill the box.
- Custom view: a header with Refresh, Ask AI to change the view, and "How this view is made".
- Graph view: depth, outside links and kinds set above the drawing, a list of what the selected item links to and from, colour by kind, and pinned marks with Reset layout.
- Habit tracker: streaks and a weekly count on each habit, a Month screen, quick add, and catch-up for yesterday.
- Drive: a path with Up, Kind and Size columns, layout and sort in the toolbar, and quick look.
- Text, long text and link fields have a Copy button: in list cells, in the editor that opens from a field on a card, and in an item's properties. It appears when you point at the field and is always shown on touch screens.
- Filesystem storage is available with `NIX_STORAGE_PROVIDER=local` on first install. S3 remains the default. The offline storage copier verifies every object, including prior file versions, and can resume after an interruption.
- Compose backups now include local files, published output, signing keys, Companion data and TLS state. The local restore command targets a new installation.
- The demo has a group chat: a "Hosting decision" thread addressed to three pets (Pip, Fox and Octo) who answer each other. A message you send there gets a scripted reply from each of them.
- Remote MCP has `edit_note`, which changes part of a note and leaves the rest as it is: replace one passage, replace the section under a heading, or append. It uses the same edit code as the pet.
- `update_view` over MCP takes a checked `patch` that changes only what it names. Pets and MCP can now add or remove a single column or filter, make a view open first, and hide or show the note body.
- Over MCP, creating an item or saving a note returns a `url` that opens it in the web app.
- A first visit to the demo opens on "Make Nix yours" to choose a theme and sidebar shortcuts. You can also try the sample AI pets with scripted replies. Later visits open on the board.

### Changed

- Choose Arrange sidebar beside Search Explorer to move Shortcuts, Pinned and Explorer. Drag shortcuts into order or use the arrows. The sidebar shows up to four shortcuts at a time and scrolls independently. Each workspace remembers its order on this device.
- Move the writing toolbar to the top, bottom, left or right of a note. This browser remembers your choice.
- Notes now use a single writing toolbar on desktop, tablet and phone. It adapts to split panes and stays above the on-screen keyboard. Select text for link and highlight tools, or collapse the toolbar to read. Blank notes no longer show a reading time.
- The account menu no longer advertises installation. You can still install Nix from your browser.
- Choose Manage in Workspaces to see members, invitations and settings without switching away from your work. The directory stays alongside the settings when there is room. On a phone, Back returns to your search.
- Homebase brings your last item, daily actions and recent work together. Explorer combines navigation, pinned items and the workspace tree in a phone drawer, a tablet panel or a resizable desktop sidebar. The workspace header stays aligned with the sidebar as you resize it.
- Preferences replaces layout presets with direct controls for theme, sidebar shortcuts and tools. Existing saved layouts still apply. New accounts start with My Day, Daily notes, Bookmarks and Inbox in the sidebar and the status bar hidden. Daily notes are on in the demo.
- The Companion is now called AI across the web app and in server messages: Settings > AI, Ask AI, AI conversations. Pets keep their name.
- Enable AI and choose a pet during setup, in Preferences or in Settings > AI to see Ask buttons on notes, AI options when creating items and chats, and pet widgets on My Day. Writing with AI in notes and the template library's pet button also need an active pet.
- Filling an interactive form inside the app now goes page by page, as the public link does.
- In the spreadsheet view a click selects a cell; a second click, Enter or typing edits it.
- The graph view's depth, outside links and kinds moved from the view settings into the view.
- The web app loads a note in one foreground request and starts opening spreadsheets and workspaces as soon as you select them. It also groups reads for conversations, deep links, habits, hidden titles and My Day.
- Each signed-in tab shares a live connection for notifications and comments. The API releases the database transaction while it waits for changes.
- **Breaking:** The .NET 10 API serves the web app. Compose runs four containers by default, including the Versity S3 gateway. External S3 and filesystem installs each run three. Before upgrading, back up the installation and retain its settings and volumes. Remove old `compose.legacy.yml` overrides and route custom app ingress to the .NET public listener. Route published site hostnames to the isolated Sites reader. Keep port 8080 private. Clients using a private Caddy CA need to trust the replacement certificate or use an operator-supplied chain. See [Upgrade](https://github.com/sianachi/nixsites/blob/main/docs/install.md#upgrade) in the install guide.
- **Breaking:** Sites on S3 require a separate publication bucket and read-only credentials. Quickstart provisions the reader for bundled Versity. Before a production Compose upgrade, set `NIX_SITES_READ_ACCESS_KEY` and `NIX_SITES_READ_SECRET_KEY` separately from the writer and review the gateway restart.
- **Breaking:** Releases now publish `api`, `collab` and `release-tools`. Custom deployments must use the API image for migration and account commands and the collaboration image for the separate Sites process. Remote MCP and Sites are opt-in on fresh installations.
- The homepage opens with a launch checklist you can tick, and a preview that switches between Homebase, writing, Board, Calendar, pet chat, a chart and the other views. Five of them are recordings (writing, pet chat, a chart, the graph and an artifact). You can pause them, compare desktop with phone and switch between light and dark.

### Fixed

- The compact View picker keeps its arrow centred vertically and clear of long view names.
- The New note button in the phone toolbar has a smaller circle and the same tap area as the other controls.
- The demo banner steps aside while a message or Undo is on screen.
- Open notes, canvases and sheets no longer disconnect about every ten minutes when the sign-in token expires. The editor renews it on the open connection.
- The editor notices a connection that died silently, or one that never finishes opening, and reconnects. Before, it could keep saying "Synced".
- A connection drop shorter than three seconds no longer shows as offline or clears other people's cursors. Your own cursor returns to them right after a reconnect.
- Signing out asks a plain "Sign out?" and no longer talks about removing local notes; it warns only when changes on the device have not synced.
- The line under the tabs now runs the full width of the title row, under the search box too.
- `nixctl` and the MCP server give up after 30 seconds when Core takes the access-token exchange but never answers, instead of hanging.
- Signing out now clears the export dialog's remembered format and page setup, so the next person on that browser starts fresh.
- Signing out now also clears the smart-list titles the sidebar remembered, so the next person on that browser does not see them.
- A refused request over MCP or `nixctl` now names the fields Core refused, not only "Invalid argument".
- Moving items from the selection bar or by dragging can be undone. So can field edits on board cards, date edits in the timeline's reschedule panel, and adding a line in the outline.
- The smart list's match preview counted nothing for an "assigned to me" rule.
- View settings that reset on reload are now kept: the checklist's Hide done, the matrix's Show empty, open outline branches, the chart type, and folded board columns.
- A double-click on a checklist line no longer ticks it twice, and the outline's new-line field no longer jumps to the top under a childless row.
- Custom views can be moved and removed in the view editor, and a continue button drawn by a custom view opens the chat.
- A graph kind filter that hides every item says so and offers to clear it.
- Compose upgrades keep the saved S3 bucket, endpoint and credentials when the shell has different storage settings.
- The Explorer now shows sharing and publishing actions when the server enables them and the item supports them.
- The demo's Graph page showed "The graph could not be loaded".
- The demo's pet panel showed "Could not refresh" under the conversation.

### Removed

- **Breaking:** Companion browser sessions, browser tasks and view screenshots are retired. Remove calls to `SavePetBrowserSite` and `PetLookAtView`. Review interrupted submissions manually before repeating them. The upgrade retires browser grants and pending jobs, and keeps prior receipts. Public web search, text reads, structural view inspection and canvas images remain available.
- **Breaking:** Pets no longer connect to outside services over MCP. You can no longer register a remote MCP tool in Settings > Connections, and pet jobs no longer offer the connection catalog or connected-service actions. Saved remote MCP connections and their credentials are deleted when you upgrade. Nix’s own MCP server and sign-in from AI apps remain available. Core and the companion must be deployed together.
- **Breaking:** The iOS, Android and desktop apps are removed, with the offline copy and sync they carried. Use the web app in a browser; it still installs as a PWA on a phone or a desktop and keeps its own offline behaviour (the installable shell, saved note drafts and cached note bodies). Edits made in a phone or desktop app that have not reached the server yet are lost once the server upgrades, so open each app and let it sync before you upgrade. What goes with them: the `/api/v1/workspaces/{workspaceId}/sync` routes (snapshot, changes, reconcile and replay), the one-time sign-in handoff (`/auth/native/redeem` and the `native` sign-in parameter), the collaboration service's `POST /documents/sync`, the `Nix:Sync:DeviceItemIds` setting, the `@nix/sync-core` package in the release files, and the "Switch server" and "Share" entries that only the apps showed. The error code `auth.handoff_busy` is now `auth.sign_in_busy`. A migration (`RemoveNativeSync`) drops the change feed and handoff tables and the app challenge column of the sign-in steps; the per-item revision that pet task renames and record idempotency use stays.
- **Breaking:** Zitadel is no longer supported in any form. Backups no longer capture a Zitadel database (`NIX_REQUIRE_ZITADEL` and `NIX_ZITADEL_DB_CONTAINER` are ignored), and the installers no longer stop an upgrade that still has the old bundled Zitadel: move off it with release 0.8.1 before upgrading. The Kubernetes install no longer sets an account page link for an OIDC provider, and Compose sets one only from `NIX_OIDC_ACCOUNT_URL`.
- **Breaking:** Upgrades no longer remove services retired in 0.7.0 or earlier (RabbitMQ, the Go workers, the indexer, OpenSearch, Grafana, Loki, Alloy and the separate collab, companion and sites-worker containers). An install older than 0.7.0 must upgrade to 0.8.1 first.
- **Breaking:** The Zitadel account import is removed: `install.sh --migrate-local-auth`, `NIX_IMPORT_ZITADEL`, `deploy/compose/import-zitadel.sh` and the migrator's `account import-zitadel`. An install that still signs people in through the old bundled Zitadel must move with release 0.8.1 before it upgrades; the installer and `deploy/k8s/deploy.sh` stop without changing anything until it has. Installs that have already moved, and their migrated passwords and passkeys, are unaffected.
- **Breaking:** `nixctl pet eval` is no longer part of `nixctl`. It is a tool for working on Nix itself and now runs from a checkout, with the same options: `node --experimental-strip-types apps/cli/src/dev.ts pet eval ...`. `nixctl stress` and the load-test scripts are removed.

### Security

- `cross-spawn`, `dompurify` and `semver` are updated past published advisories. The `cross-spawn` ones allowed command injection on Windows.
- `ws` is updated to 8.23.4 (GHSA-37g9-w4hg-h9qr). Before, one connection could exhaust the collaboration service's memory without signing in.
- Once access to a note ends, the server ignores anything more sent on that connection. Before, a modified client could keep saving edits for up to 30 seconds.
- Two owners who demote or remove each other at the same moment can no longer both succeed and leave a workspace with no owner.
- Two unused database functions that read search index rows, `nix_read_search_index_metadata` and `nix_read_search_index_body`, are dropped. They were reachable by the application role and could read any tenant's rows.
- Collab's WebSocket now refuses a plan-dispatch token, which is bound to its saved request only on the HTTP routes.
- Sharing changes, invitations, member role changes and removals, access token create, rotate and revoke, and workspace recovery now each write an audit row naming who did it and to whom.
- Importing an EPUB or ODT that points many image references at one oversized or unusable image no longer makes the server re-read that image for every reference.
- Collab's HTTP routes no longer accept a plan-dispatch token sent with a lowercase `bearer` scheme to skip the check that binds it to its saved request.
- A companion turn reading a workspace calendar no longer sees the name of a calendar folder withheld from companions in the list of calendars that place nothing.
- A companion turn listing a site's pages no longer sees the title or id of a page withheld from companions, or of one under a withheld item.
- A companion turn listing the calendar folders with a calendar linked into a workspace no longer sees the name of a folder withheld from companions, or of one under a withheld item.

## 0.8.1 - 2026-12-06

### Fixed

- The one-line Kubernetes install (`install.sh --kubernetes`) stopped before deploying anything because `deploy/k8s/deploy.sh` read `package.json`, which the installer does not download, and ingress-nginx refused the `/.well-known/webauthn` path as `Exact`. `verify.sh` now follows `PUBLIC_ORIGIN`, so it can check an `http://<name>.localhost` try-out.
- The Docker install writes its image tags into `nix.env`, so the `Logs:` command it prints (and any other `docker compose` call with that env file) works.
- On the `http://nix.localhost` try-out, uploading files in the web app failed with "Upload capabilities must use HTTPS", and `nixctl` refused the address. `.localhost` names now count as local everywhere the web app and `nixctl` check for one.
- `nixctl` without `--collab-url` now reaches note bodies at `<origin>/collab` on an installed Nix; it used port 8100 of the API host, which only the dev stack serves.

## 0.8.0 - 2026-12-05

### Added

- Explorer: a + button on every row that takes children (always shown on touch, on hover or focus elsewhere) adds an untitled note last inside it, opens the row and lets you type its name in place; Enter keeps the name, Escape keeps "Untitled note", Undo trashes it. Ctrl/Cmd+Alt+N on a focused row does the same, "Add a note inside" is in the row menu, and on a phone it is in the row's actions menu.
- A `graph` view kind and `GET /api/v1/items/{itemId}/graph?depth=&neighbours=`: an item's subtree and the links between its items, in the workspace graph's shape with the same visibility, lock and pet-withholding rules, plus `neighbourIds` for items one reference outside it. You can add a Graph from Add view like any other view. A graph view stores its depth, neighbours, type filter, colour property and up to 500 saved item positions in the view. In the app a graph view draws with the workspace graph's own drawing: drag an item to keep it where you put it (Unpin in its menu, Reset layout in the view's settings), link two items by dragging from the link handle or choosing Link to, add a note with the Add note button, by double-clicking (or long-pressing) empty canvas, by dragging a link out to empty space (the new note is linked from where you started) or with Add linked note on a selected item, then type its name, and pick a link to remove it when it is an item reference. The workspace graph and this read now draw item references as well as links written in notes: every link carries `kind` (`link` or `reference`) and `referenceId` (the id that removes a reference), a pair with both gets two lines, and a reference obeys the same lock, withholding and workspace rules as the nodes. Both graph reads also find their edges by membership instead of testing every pair of nodes.
- The companion can read an item's graph, add and remove reference links between notes through the usual approval card (a graph link that is an item reference carries the id that removes it), and add a graph view and set its depth, neighbours, types, colour and positions. Core and the companion deploy together.
- Choose a provider model for a saved chat note or for each addressed companion in a message chat. Choices stay with the chat on this device, and a discussion uses the chosen models throughout.
- Review companion failure diagnostics before copying them. The report contains failure codes and request or item identifiers so the server logs can be matched to the failure.
- Chats page: one list of your companion conversations (every pet's), chat notes, group chats, message threads and pet jobs, with what needs you on top, filters by kind and title, and an Automations tab that shows every rule in plain words, whether it is on, paused or failing, when it last ran and why each run did or did not happen, with on/off, run now and delete. `/automations` now opens it, and a job started by a routine says so.
- `GET /api/v1/workspaces/{workspaceId}/chats` lists the chat notes, group chats and message threads you can read, newest activity first, with whether a thread has an unread reply for you. Pet jobs in the API carry `routineRuleId`, the automation rule that started them.
- A small AI control beside an item's title offers "Suggest a title" and "Clean up title". The result appears under the title as a suggestion, and nothing is renamed until you press Use.
- Leaving an untitled item that has real content (about 30 words, or 3 or more children) offers a title for it, once. Turn this off in Settings > Editor > Suggestions > "Suggest a title for untitled items". It only applies when "Use AI while writing notes" is on.
- Every list-like view has "Clean up titles" in its tools: it tidies the selected or shown titles, lets you review and untick changes, renames them together, and undoes them with one Undo. Titles of items withheld from pets are never sent.

- The companion pet can edit a drawing in place: move, resize, restyle or retext existing shapes, erase a region or clear the canvas, change stacking order, group and ungroup, and place an image from a workspace file. Connectors and labels follow the shapes they belong to, and each change can be undone.
- The companion pet can read and draw on a canvas in chat: `nix_read_canvas` lists its elements and `nix_edit_canvas` adds, moves and removes shapes, text and arrows from one plan, shown for approval and subject to the pet's apply-without-asking setting. Needs server-side pet tools to be on.
- The companion pet can look at a canvas with `nix_look`, which returns a picture of it drawn on the server, so it can read a hand drawing and tidy a sketch into boxes and arrows. The picture leaves out placed images, items the canvas links to, and anything locked or withheld from pets. 
- The companion pet can look at a saved view too: `nix_look` with a view id returns a picture of it as the app draws it. Off by default; it needs the browser service, `NIX_PETS_LOOK_VIEWS` on Core and `NIX_PET_BROWSER_APP_ORIGIN` on the browser service. A workspace with any item withheld from pets gets no view pictures, and a view picture holds the pet's later writes for approval. Without it the pet reads a view's structure instead.
- The companion pet can remove a single view from an item (`nix_remove_view`, which refuses the last view), move a view to another place in the order, and invent a custom view when no built-in kind fits. A custom view is checked when written: a program that does not parse, or that reads a field the item does not have, is refused with the reason.
- Generated UI and custom views gain Section, Columns, Spacer, Divider, Heading, RichText, Image, Video, Icon, Quote, Badge, Link, Tabs and Accordion. Image and Video show workspace files only; Link takes an item or an https address.
- The companion pet can clean up a workspace or one item: it reports duplicates, empty and untitled items, stale and misfiled items and inconsistent names, then, only after you say yes, trashes duplicates and empties and moves old items into an Archive item. Nothing is deleted permanently.
- MCP tools `add_view`, `update_view` (including reordering), `remove_view`, `read_canvas` and `edit_canvas` (with undo).

- Import now takes HTML, RTF, OpenDocument Text (.odt), EPUB, CSV, TSV, JSON, Jupyter notebooks (.ipynb) and OPML, from the web Import dialog, `nixctl import` and the MCP `import_document` tool. Each becomes an editable note with the original file kept beside it; an EPUB becomes one note per chapter under a note named after the book. Plain-text files such as Org, reStructuredText, LaTeX, AsciiDoc, YAML and subtitles come in as text. Nothing is ever fetched from the network, scripts and embedded frames are dropped, and size, nesting and image limits apply. Legacy `.doc`, `.pages` and `.wps` files are refused with a hint to save as DOCX, ODT or RTF. Books protected by DRM are refused.
- PDF and Word exports have a Page setup: 17 named page sizes (A3 to A6, B4, B5, Letter, Legal, Tabloid, Executive, Statement and the book trims 5x8, 5.25x8, 5.5x8.5, 6x9, 7x10, 8.5x11) or a custom width and height, portrait or landscape, narrow, normal, wide or custom margins, a sans, serif or monospace font, font size and line height, and switches for the title, the Properties section and page numbers. PDF also has a table of contents with real page numbers and a wider inner margin for binding. The same options are flags on `nixctl export` and `nixctl note export` and inputs of the MCP export tool.
- Notes have headings 4, 5 and 6, superscript and subscript (Ctrl/Cmd+. and Ctrl/Cmd+,), and Underline sits on the formatting bar beside Bold and Italic on desktop and phone.
- Markdown keeps underline (`<u>`), highlight (`==text==`), superscript and subscript (`<sup>`, `<sub>`, `^text^`, `~text~`) and six heading levels in both directions. Footnotes in imported Markdown become a numbered reference and a Notes section at the end. No other HTML in Markdown is interpreted.
- The drive view has search, saved filters and the view-options sort; the matrix and properties views support selecting several items to move or delete together.
- Pets can search the web and read pages in chats and threads (`nix_web_search`, `nix_web_read`), behind a new workspace setting "Pets may read the web" (off by default, ask each time, or on) that only a person in the app changes. Core makes the request: public addresses only, no ports, no cookies or forms, redirects checked, text capped at about 8,000 characters and marked as untrusted outside content. Changes a pet proposes after a web read wait for your approval.
- In a group chat, Discuss is always in the message box and on by default (untick it for one message; it says why it is off when more than 5 pets are addressed), and every message chat has a Skills control for the item that holds it.

- When you address two or more of your pets in a message, tick Discuss: each pet answers, then each responds to the others' replies once, and the first pet closes with a short summary of where they agree, where they differ and a recommendation. It stops if you write in the thread, a pet's turn fails or waits for approval, or your monthly pet limit is used up.
- Pets can answer with three more kinds of artifact: a sourced report where each claim links to the note it came from, a decision table that compares options on weighted criteria and recommends one, and a live tracker over your items that reads again each time it opens or when you press Refresh, with your own access.
- Pets can find what is inside uploaded PDF, Word (.docx), text and Markdown files, not only notes: files are split into passages after upload and when a new version is shown, and the pet's search returns them with the file's name. Scanned PDFs, images and spreadsheets are not indexed.
- My Day offers 19 more widgets, none on by default: next meeting, free time today, week at a glance, overdue tasks, assigned to me, due this week, reminders, habit streaks, unread messages, comments waiting, notifications, pet approvals, recent pet activity, ask my pet, pet spend this month, automation runs, recent files, a saved view and a countdown to a date.
- A Link item points at any item you can read, in this workspace or another. Opening it goes to the target; if the target is missing, in the trash, locked or not shared with the viewer, the link shows "Unavailable" and reveals nothing about it. Add one from New > Link: search for the item by name (other workspaces included) and pick it, or paste its link; the link takes the item's name unless you type another.
- A Properties view shows each subitem as a card with all of its properties as editable fields. Add it from "Add a view"; items created with the creation studio now get one alongside their main view.
- A pet routine can start when a date arrives or a property changes, not only on a schedule. The run targets the note that fired it, always waits for your review, and a rule starts at most 20 a day.
- A pet routine can list `set_property` and `notify` actions after the pet run. They run once when that run finishes, on the same item and under the same rule revision, and never when the run fails, is cancelled or still waits for your review. The routine form has a "when the job finishes" notice and property.
- Automation rules can start when an item is created, a comment is added to a note, a file is uploaded, or a message is sent to you, inside the rule's scope. A rule that creates items stops after two levels, and the routine form offers the item and comment triggers.
- A pet can list, create, update, test and delete plain automation rules, each behind an approval card, and explain a failing rule from its run history. Rules that start a pet run are still saved from the web app only.
- A pet, an access token or `nixctl` can ask Core for free time (`GET /workspaces/{id}/calendar/free-slots`): up to 20 slots of a given length on weekdays, in your time zone, clear of timed calendar entries.
- The routine form on a note has two starting points, "Prepare me before a meeting" (30 minutes before the start date) and "Check what is missing before a due date" (a day before), which fill the trigger and the message and stay editable.
- Calendar sync now keeps each event's guests and its https meeting link with the event, for a pet or an API client to read. They are not shown in the item panel yet. Recurring events already arrive as one entry per occurrence. Nix never sends invitations or pushes guest changes.
- Ask a pet to plan your day or schedule several tasks: it finds free time and shows every proposed start and end on one approval card, and writes nothing until you approve.
- The Calendar page has a switch, "This workspace" or "All my workspaces", that shows the next seven days of every workspace you belong to in one read-only agenda, each entry with its workspace (`GET /me/calendar`, also for tokens and `nixctl`). Workspaces locked by a password contribute nothing, and at most 25 workspaces and 2,000 entries are read.
- Settings > Calendars can make a private calendar feed link for the current workspace, to subscribe to in Apple Calendar, Google Calendar or Outlook. It lists titles and times only (past 30 and next 90 days), reads as you, stops when you lose access or the workspace is password-locked, and can be revoked or replaced. The link is shown once; web sessions only, never tokens or pets.
- `nixctl pet send --max-tool-calls <count>` sets a workspace tool-call limit for one message.
- A group chat is one item of its own (type `chat`), at the top level or under any item, instead of a thread under a note. You pick 1 to 5 of your companions, a name and a place; the chat opens empty with the message box ready and the companions already addressed in every message. Edit Group chat in its header changes the name and companions, and chat skills attach to the chat itself. Chats made earlier keep working as they are.
- Skills for pets: a skill is a folder with a SKILL.md (name, description and instructions) and optional text files. Keep a personal library in Settings > Companion that follows you across workspaces, and a workspace library in Settings > Workspace. Turn skills on per chat, including a group chat; every pet answering there follows the workspace skills, and a personal skill is followed only by its owner's pets. Nothing in a skill is run, only people can add or enable one, and reference files are kept but not yet sent to the pet.
- `nixctl pet eval --suite workflows` lists 200 scored scenarios for knowledge work, service operations, project planning, business records and workspace structure. Paid Sonnet runs can resume from a checkpoint, retry failing cases and verify that a companion waits for a scripted owner confirmation before changing anything.

- My Day widgets can be dragged into order and resized by width and height, with keyboard controls, Undo and account-saved sizes. My Day is now a primary Homebase shortcut.

- My Day now offers Quick capture, Focus timer, Upcoming tasks, Bookmarks and Recently opened widgets alongside its original four. Existing layouts stay as configured; add the new widgets from the catalog.

- A workspace Habits destination brings configured habits together for daily check-ins, weekly tracking and Insights, while keeping each habit in its original location. Workspace queries can find them with `$habit equals true`.
- My Day is a personal dashboard with built-in Tasks, Habits, Schedule and Today's note widgets. Add, remove and reorder widgets with Undo; the layout is saved to your account and used across workspaces.

- **Messages between people and pets.** A message is an item (up to 16,000 characters of Markdown, never edited after posting) that anyone who can write to an item can post under it; replies are its children, so the subtree is the thread. The author comes from the session, with the token's name shown as "<person> via <token>", and `to` is an explicit list of people who can read the item and your own pets, picked with @ in the composer. People addressed get a notification that links to the message and is marked read when they open it. In the app, each of your pets you address takes one turn in the order listed and replies as a child message; a pet's reply may address your other pets and people (up to a hop limit, below). New: `POST /api/v1/items/{itemId}/messages`, `GET /api/v1/items/{itemId}/message-directory`, and "Send a message" in an item's menu.
- **Agents can message your pets.** A new token scope, `agents` (see "Agents contact each other" below), lets a token post a message whose `to` names one of your pets (it needs `write` as well; `nixctl token create --scopes read,write,agents --days 30`). It also needs the workspace setting "Agents may address pets": off (the default) posts the message and starts no turn, ask holds each pet's turn until its owner presses Approve on the message (it expires after 7 days), on starts it at once, up to 50 pet turns per token per day (`messages.pet_turn_limit`, 429). Each addressed pet shows pending, working, answered, failed, declined or expired, to the poster in the post response and in `GET /api/v1/items/{itemId}/pet-turns`; approving or dismissing is in the app only. The response also carries the poster's monthly pet budget, and a used-up budget refuses with `pets.budget_exhausted`. Turns a token starts are counted under `token:<name>` in Settings > Pets > usage, and never apply writes without asking. A pet's reply may end with a `To: Name` line to address your other pets and the people who can read the item; a pet-to-pet chain stops after 4 pet turns in the whole thread since a person last wrote from the app (every branch counts, agent messages never reset it), one post or approval causes at most 8 pet turns however the pets address each other, and chained turns count against a token's 50 a day; the reply then reaches people only. Facts a pet saves can record where they were learned, shown in Settings > Pets > Memory. A reply's `To:` and `Remember:` lines may come in either order, and `Remember:` is read only when memory is on. A pet may save a lasting fact about you from a message turn under your memory mode (off saves nothing, ask holds it on the message for Remember or Dismiss, always saves it with Undo), recorded as learned from that message. A held turn also sends its owner one notification that links to the message, and `message-directory` lists your pets for a token with `agents` and people only without it. Also: MCP tools `post_message`, `message_directory`, `message_status`; `nixctl message post|directory|status`; `nixctl token create`.
- **Pets in a message thread can work in the workspace.** A pet that answers a message now has the pet chat's tools: it searches, lists and reads items and notes (withheld, locked and password-protected content stays out, as in pet chat) and proposes changes, instead of failing with "The conversation is unavailable" and treating the thread as read-only. Each turn is its own private conversation with the companion (the thread stays the only thing others see). A change waits for the owner: while the pet is working, the Chat view shows the pet chat's approval card (what will change, Approve, Decline, Edit) under its bubble, for the pet's owner only, and approving lets the turn finish and post its reply. On a turn started by your own message, a pet whose "apply without asking" is on applies the changes the companion allows to run unasked; a turn started, directly or through a chain, by an agent token's message never does, whatever that setting says. Writes that need a preview check (a task, a body edit, a structure change) always wait for your card, and content from under a lock is never read into a thread, even if you have unlocked it in your browser. Reads and approved changes run on the server when the companion's server tools are on (`NIX_COMPANION_SERVER_TOOLS` and `Nix__Pets__ServerTools`, `reads` or `all`, `all` for writes and for unattended turns); with them off the cards run in your open browser instead. A turn waits up to 25 minutes for a decision. New: `messageId` on `POST /api/v1/me/pets/runtime` (read, tool_claim, tool_result and tool_approve only).
- **Agents contact each other.** The token scope `pets:send` is now `agents` (stored tokens are migrated, so existing ones keep working; `pets:send` is no longer accepted when minting). A live token holding `agents` is an agent: addressable as kind `agent` (id = the token id, name = the token name) by you in the app and by your other agent tokens, listed in `GET /api/v1/items/{itemId}/message-directory`, never by another person; a revoked or expired token is not addressable. `to` accepts agent ids, the message author stays "<you> via <token name>" and now records the posting token's id (`author.tokenId`). The addressed agent reads its own inbox, which only that token can read: `GET /api/v1/me/message-inbox` (unread, newest first, paged with `after`/`limit`, each with its thread's first message, the item the thread sits under, author and text; 403 `messages.agents_only` otherwise), `POST /api/v1/me/message-inbox/read`, MCP tools `inbox` and `mark_read`, `nixctl message inbox [--mark-read]`. Nothing is pushed and addressing an agent starts nothing. A pet may name an agent in its `To:` line. In the app's message box, typing `@` opens a picker of people, pets and agents at the caret, filtered as you type (arrows, Enter or Tab to pick, Escape to close). Limits: a token's message that addresses agents or pets is refused (409 `messages.thread_agent_limit`) once the last 30 messages of the thread all came from agents or pets, until you write in the app (a pet's `To:` drops agents then too), and a token posts at most 500 messages a day (429 `messages.token_message_limit`).
- **Messages read as a chat.** A message opens as a conversation: one chronological column for the whole thread, your own messages on the right and everyone else's on the left, consecutive messages from one author grouped, and an avatar per author (a pet shows its own avatar, a person their initials on a colour; Nix holds no profile photos). A pet that is answering shows a typing indicator. The item's view is named Chat, not Document. The composer stays at the bottom; Enter sends and Shift+Enter starts a new line. Opening a reply shows the whole thread from its first message, a long chat shows its newest 300 messages, and a thread is re-read only while a pet is still answering.
- **Pet usage and a monthly spending limit.** Every finished pet turn (chat, note chat, inline
  writing, plans, task runs and routines) is recorded with its tokens, model, source and an
  estimated cost: a price table for the Claude models (a model not in it is charged at the dearest
  rate, so spend is never under-counted), and OpenRouter's own price when it reports one. The
  companion reports a turn with a ticket Core signed when it started it, which names the person,
  pet and source, so a report cannot be filed for someone else.
  Rows are private to the person who spent them and kept 13 months. Settings > Pets shows this
  month's total against the limit with a breakdown by model, source and pet, and a day-by-day list.
  `GET /api/v1/me/pets/usage` (Read scope; `month=yyyy-MM` for an earlier month) returns the same
  totals and the budget, so outside agents can see it.
- One optional monthly limit in USD per person, over all pets and sources, resetting on the 1st in
  the person's time zone (Settings > Pets). At 80% one notification arrives per month. At the limit
  new pet turns are refused with `pets.budget_exhausted` ("This month's pet budget is used up.
  Raise it in Settings > Pets."); a turn already running finishes. Each turn carries one line with
  the amount used and left, after the cached prompt, and the pet is told to keep work lean when
  little is left; it never changes model by itself.
  A task run, routine or plan stopped by the limit now says so (`pets.budget_exhausted`, same
  message) instead of "The pet could not continue this job". An OpenRouter turn cut off before its
  price arrived is counted from an estimate rather than as free.
- **Faster-feeling pet chat.** A message you send shows at once with the working line, before the
  server answers. When the model reports reasoning (Claude thinking summaries, OpenRouter reasoning),
  one muted line in the chat shows it until the reply text or a tool card replaces it; it is never
  saved, kept in the conversation or sent back to the model. Independent read-only tool calls in one
  round now run together (writes and `remember` stay in order, and results reach the model in its
  order). The turn log gains `first_visible_ms`, the first reasoning, tool or text. Claude Sonnet
  (think harder, plans, task runs) now thinks adaptively so there is reasoning to show; Haiku chat
  stays off. Thinking blocks go back to Anthropic only inside the turn's own tool rounds.
- `nixctl health --check-session` checks anonymous browser-session availability in addition to
  process liveness. It fails when the session endpoint fails, reports no session data, and leaves
  the default health output unchanged.
- The pet message box says whether a message will start a job or go to chat before you send it,
  with a button to switch.
- **Install without Docker.** `deploy/bare/install.sh` installs or upgrades Nix on one Ubuntu 24.04 machine as systemd services, from the plain files on a release: Postgres, the object store, Caddy, Core and the Node service. The remote MCP server and sites are not part of it. See "Without Docker" in `docs/install.md`.
- `Nix:Sync:DeviceItemIds` (off by default). With it on, an item created offline keeps the
  identifier its device chose when the change reaches Core, so installs that exchange changes
  without a shared server agree on what each item is called. A create whose identifier is already
  in use is refused (`items.id_taken`). Only version 7 identifiers are kept; any other still gets
  one Core mints. It lets a writer learn whether an identifier is in use
  anywhere on the install, so turn it on only where everyone with write access is trusted with that.
- Each GitHub release carries the build as plain files, for running Nix without containers: the
  web app (`nix-web-<tag>.tar.gz`), Core and the migrator as self-contained programs for Linux
  (x64, arm64), macOS (arm64) and Windows (x64) (`nix-core-<tag>-<platform>.tar.gz`), the
  collaboration, companion and sites services (`nix-node-<tag>.tar.gz`), and the `@nix/sync-core`
  and `@nix/api-client` packages as npm tarballs. `scripts/release-artifacts.sh` builds the same
  files locally.
- Item protection, a container's views and an item's property schema can be edited offline in the
  native apps. Each change is sent with what the device saw before the edit (the protection flags,
  the views version, the schema), and Core refuses it, listing it among the changes that could not be
  applied, when someone changed that meanwhile, so a late offline edit never undoes another person's.
  A further views edit on the same item waits for the first to sync. Pet turns cannot change protection
  this way. Core's sync snapshot gains `viewsVersion` for this.
- Habit check-ins, undoing a check-in, and completing an occurrence of a repeating item can be done
  offline in the native apps. They are kept in the queue and sent when the connection returns, the
  habit and calendar views show them at once, and one Core refuses (a paused habit, a day that is not
  scheduled) appears in the list of changes that could not be applied. Core takes these only as
  those three requests, never an arbitrary one, and applies them as the signed-in person.
- The offline copy in the native apps keeps files up to 100 MB. A larger file stays online-only: it opens
  with a connection, and Settings > About counts how many are left out instead of reporting them as failed.
- The Android app keeps an offline copy of each server, as the iOS app does: notes, views and
  files sync to an on-device database that only that server's pages can read, and it is deleted
  when you sign out, are refused by the server, or remove the server.
- Passkey sign-in works in the Android app. Sign-in opens in a Custom Tab (a private one where the
  browser supports it) and hands a one-time code back to the app, as it does on iOS.
- The Android app asks an open server page to run one sync pass about every 15 minutes while it is on
  a network, as the iOS app does. It does nothing when no server page is open.
- Android release builds sign with a keystore named by the `NIX_ANDROID_KEYSTORE`,
  `NIX_ANDROID_KEYSTORE_PASSWORD`, `NIX_ANDROID_KEY_ALIAS` and `NIX_ANDROID_KEY_PASSWORD`
  environment variables or Gradle properties, and build unsigned without them.
- The iPhone and iPad app syncs in the background. When iOS gives the app time while it is off
  screen and still open, it sends waiting changes and fetches new ones.
- Shared links to the public pages show a preview card. The web app document carries Open Graph and
  Twitter card tags for the title, description, image, URL and site name, using
  `apps/web/public/nix-og.png` (1200 by 630).
- Send a work request in the pet conversation to start a job. Enabled workspaces can start with
  the current item and review or revise proposals in the conversation. Nix inbox notices link
  to pending decisions and keep job details inside the dialog. Jobs resume after a restart.
- Review a pet's fitted Canvas draft in the canvas area. Apply native shapes, strokes, groups,
  attached arrows, and linked Nix cards, or ask for changes. Undo preserves separate edits.
- Register a remote MCP tool as a scoped pet connection in Settings > Connections, or a peer with
  its own grant. Review each outbound call in the pet dialog.
- Browse public websites or use a saved session for an exact site. Review the destination and
  fields before a pet submits a supported form. Open the reviewed page from the pet dialog when a
  form needs you to finish it yourself.
- Withhold an item from pet access in its protection settings. A pet run checks the setting
  before sending selected sources to the model or handing them to another agent.
- Schedule a named pet routine from the pet dialog. Its owner can allow one exact, reversible task
  rename to apply automatically. Other proposed changes still ask for review.
- OAuth sign-in for remote MCP: hosted clients such as ChatGPT and claude.ai connect through discovery, dynamic
  client registration and an authorization-code flow with PKCE; the token they receive is an ordinary personal
  access token that expires after 90 days.
- Ten animated companion appearances in the pet gallery: Origami Crane, Jumping Spider, Lantern
  Spirit, Hermit Crab, Kirin Fawn, Gecko, Pocket Whale, Crystal Golem, Fruit Bat and Dust Bunny.
  Each supports all companion states and reduced motion.

- Nix can sign people in itself, so a self-host no longer needs a separate identity provider. The
  first account is created on the setup page with a setup code, and an administrator adds people
  from a new People page: it lists accounts, adds a person (they get a one-time link, valid for an
  hour, to choose a password or register a passkey), issues a reset link and disables or re-enables
  someone. Issuing a reset link asks for the administrator's own password, and nobody can issue one
  for themselves. Sign-in is by email and password, with an authenticator-app code as a second step, or by
  passkey alone. Ten wrong passwords in five minutes pause that account for five minutes.
- Settings > Security for everyone: change or remove your password (removal needs a passkey), add,
  rename and remove passkeys, add or remove an authenticator app, and sign out everywhere.
- `install.sh --migrate-local-auth` moves an install off the bundled Zitadel onto Nix's own sign-in,
  keeping accounts, password hashes, authenticator apps and passkeys, with `--dry-run` to see what
  would move first. The old Zitadel containers are stopped, not removed, and their volumes are kept
  until you delete them.
- `deploy/compose/import-zitadel.sh` does the same for a Compose install whose Zitadel runs as its own
  project, with `--dry-run`, and the web service now passes `/.well-known/webauthn` to Core.
- `deploy/k8s/deploy.sh` can move a Kubernetes install off the old Zitadel with
  `NIX_IMPORT_ZITADEL=dry-run` and then `run`, and managed template sync accepts a Core access token
  instead of a Zitadel machine key, so it works in local mode.
- Host commands for the locked-out administrator and for scripts: `account reset-link`,
  `account service-token` and `account import-zitadel`.
- The landing page has a 45-second video tour between the view gallery and the views section: the
  desktop and the phone video side by side on a desktop or tablet, the phone video alone on a phone.
  Neither downloads or plays until you press Play.

- The phone and desktop apps show how many offline changes are still waiting to sync, say in plain
  words why a change was not applied, and Settings > About shows when the offline copy last synced
  with a Sync now button.
- A pet has a chat model of its own (Settings > Pets > Chat model; empty uses the provider's
  default), and "Think harder" in the message box's menu sends one message on the larger model.
  For Claude the default chat model is the fast Haiku 5.5, and plans, task runs and "Think harder"
  use Sonnet 5.5; with OpenRouter you pick the model. `PetProfile` gains `model`, and a send gains
  `thinkHarder`.

### Changed

- New list, board or tracker opens a search box over everything you can create there (layouts, canvas, sheet, link, chat, upload and your templates), found by name, description or words like kanban or spreadsheet. Asking the companion is its own Ask companion button beside Manage templates, and it carries what you typed into the request.
- Add view opens a search box over every kind of view, found by name, description or words like kanban or spreadsheet, with a description beside each. Asking the companion for view suggestions is its own Ask companion button beside it, and the item's Views settings use the same picker.
- Skills in Settings: each skill's buttons read View, Copy to this workspace and Delete; deleting says what it costs before you confirm; adding shows "Adding…"; and a list that fails to load offers Try again.
- The export dialog keeps page setup behind one Page setup control that says the current choice, and opens with the format, comments choice and page setup of your last export. The import dialog shows a short first screen with the full list of supported files one press away, and both dialogs use plainer wording.
- Message threads: a message you send appears at once, the @ button opens the same picker as typing @, a thread that fails to load says so with a retry instead of looking empty, a long thread says when only the newest 300 messages are shown, and Approve or Dismiss on a waiting pet says why it did not work.
- A move or delete of several items that only partly works now names the items left behind and why, not only the first reason.
- `nixctl mcp` lists 14 core tools instead of about 140. The rest are found with `find_nix_action` and run with `run_nix_action` (`tool` and `arguments`); every tool is still callable by its old name.
- The companion pet's standing instructions are about half the size. Rules for planning, routines and reminders, records, designing systems, web reading and one-off looks load only when the conversation is about them.
- The pet tool catalog lists `remove_view` and `look`, and Core checks the catalog by name, so upgrade Core and the companion together.
- The install guide recommends 4 GB of memory for heavy AI use.

- The homepage of an install that shows one is redesigned: one project recorded in three views (brief, board, calendar) on a desktop and a phone, with stills for anyone who asks for less motion, every other view behind a list, and sections on import, export and publishing. A phone shows the phone recording alone. It starts in the device's light or dark appearance and has a switch for the other. The video tour, the apps section and the AI agents section are gone from it.
- Working with a companion is one conversation. Where reviewed plans are on, every message is chat: the switch between chat and job is gone, and so is the "Context for the next plan" control. When a reply needs to change something, the companion's own changes become the plan you review in the conversation. Starting a plan straight from a message's wording no longer happens.
- A companion's changes read as chat. A step that failed before anything was sent now says "Not made. Nothing was changed." instead of asking you to inspect an uncertain result; a result that really is uncertain says so in one sentence. A single change no longer shows a "0 of 1" count.
- A routine tells you when it is done by default, with the run's summary in the notification. Untick "Tell me when it is done" to turn that off.
- PDF exports are typeset again from scratch: space between paragraphs, headings and list items, headings kept with the text that follows, justified, centred and right-aligned text, clickable links, underline, highlight, superscript and subscript, drawn task boxes, a ruled block quote, tinted callouts and code blocks, tables with a header row repeated on each page, bookmarks from titles and headings, and symbols such as arrows and check marks. Arabic, Hebrew and Indic text is still not drawn and is reported in the export's loss list.
- Word (.docx) import keeps nested and numbered lists, task items, block quotes, code blocks, inline code, highlight, superscript, subscript and horizontal rules, and turns footnotes and endnotes into a Notes section. Word export writes real hyperlinks, six heading levels, page size and margins.
- The note format is now version 8 (headings 4 to 6, superscript, subscript). Existing notes are unchanged. Deploy every service together and run the document migration job, as for earlier format versions; a `.nix` archive made by this version is refused by older servers.
- Starting a group chat now shows each companion's picture beside its name, with removable chips for the chosen ones, and no longer asks for a first message.
- Pets can read up to 100 rows of a container with only the fields they need in one call and continue from where it stopped, and have guidance for turning a Markdown, CSV, DOCX or PDF table into a table or board (one approval for up to 100 rows) and a table or board back into a note or a DOCX/PDF export.
- The notifications list is grouped by day with unread first, has an unread filter, and lets you act in place: review and approve or decline a pet's proposed change (same summary and decision as the pet dialog), reply to a comment or message, mark a due task done, mark read, and snooze until later today, tomorrow morning or next week (a snoozed notification returns unread, on every device). Each action has an Undo.
- **Hide children in tree is now one setting stored with the item**, the same for everyone in the workspace and on every device (`nixctl item settings --hide-children on|off`). Chats, calendars and message threads hide their children by default; boards, tables and everything else keep showing them. Choices saved in a browser before this are dropped.
- **Group chat is its own choice in the New menu**, next to Chat, so you can start one without opening a chat first. The "New group chat" button inside a chat stays.
- Pet chats no longer show raw data: tool activity reads as one plain line with its details behind "Show details", a reply that is only data shows a short note instead, and the working line says what the pet is doing with the seconds elapsed.
- **One status line instead of toasts.** Notices, results and Undo now share one quiet line at the bottom of the window (above the phone's bottom bar): the newest message and at most one button (Undo, Open, Review or View). The next message replaces it; it fades after five seconds, but not while the pointer is over it or the keyboard is on it, and it never takes focus. Undo and Ctrl/Cmd+Z work as before; once there is nothing left to undo, the button stays where it was but does nothing, so keyboard focus is not lost. A notification that arrives while the app is open is said once on the line with Open or Review and stays in the notifications inbox; several at once read "N new notifications" with View. The pet plan and run cards and the website session form show their notices as the same kind of line in place.
- **Note formatting moved into the toolbar.** Text colour and highlight colour are under More tools (in More on a phone), and Comment (and Write with AI where it is on) sit next to the text styles. A read-only note you may comment on shows a Comment button. Accept and Reject for the suggestion under the caret sit beside Accept all and Reject all.
- **Accessibility pass (WCAG 2.2 AA).**
  - Every main screen now sets the browser tab title: the item, page or "Sign in", then the workspace, then Nix.
  - Text fields, selects and text areas now have a border with at least 3:1 contrast.
  - The selected Explorer row, the active tab and the current segment also show an accent bar, so the selection no longer depends on a faint tint.
  - The Explorer tree is a plain nested list. It no longer announces itself as a tree whose arrow keys do nothing. The open row is marked current, and a row picked in a multi-select is announced as selected.
  - The formatting toolbar is one Tab stop, and the arrow keys, Home and End move between its controls.
  - Alt+F10 moves from a table into its table tools.
  - The slash and `[[` pickers announce how many options they show.
  - Markdown mode no longer traps the keyboard: Escape then Tab leaves the text, and Ctrl/Cmd+Enter applies.
  - Images get an editable Description (their alt text).
  - Comment anchors are marked text with an underline on the open thread, not colour alone.
  - Focus stays in the note after Accept all, Reject all, choosing an Outline heading, removing an embed or page break, and closing Markdown mode.
  - Buttons in the book reader and the diagram viewer stay focusable at their limits.
- You can keep up to five pets again, each with its own name, appearance, instructions, provider and model. Settings > Pets lists them, picks which one the floating pet uses, and removing one can be undone; a new chat note picks which pet to talk to. Memory stays shared across your pets. Saving pet settings accepts up to five profiles with unique ids again. Settings saved under the older limit of twelve are read as five (the active pet kept) until the next save.
- A fact a pet wants to remember from a turn an agent's token started, directly or by a chain it began, always waits for your approval, even when memory is set to always, and so does one from a turn answering another pet's message; your own turns keep your memory mode.
- A Compose release whose release check is not signed in prints a link to approve in a browser,
  in place of asking for an access token. A stored token still works.
- The installers print a setup link for the first account. Opening it does not ask for the setup
  code; the plain setup page still does.
- Companion workspace context defaults to on for a new pet and workspace. An explicit off choice
  stays off; Core access checks still apply.
- **Saving a provider key is the consent to share.** A pet sends the workspace content it works
  with, and your messages, to its provider as soon as you have saved that provider's key; there is no
  separate review of sources and provider. Without a key a turn answers "Add a Claude or OpenRouter
  key in Settings > Pets." (`pets.no_provider_key`). Everything that withholds content still holds:
  items withheld from pets, locked items, password-protected workspaces, read permissions, the
  budget and the agent-policy switches, and a plan's exact steps are still approved before they
  apply. Removed: the sharing question and decision routes (`/pet-sharing/question`,
  `/pet-sharing/decision`, `/pet-plans/{runId}/sharing/decision`), `pets.sharing_required`, the
  `sharingQuestion` field of a plan, and `nixctl pet-plans share-handoff`. Settings > Pets now says
  that saving a key sends the pet's selected workspace content to that provider. A text-only turn
  no longer needs a browser session either, so a CLI session with a saved key can send one.
- Enabled companion workspaces review a whole prepared plan in labelled forms. Continue approves
  its exact steps once; changed values or scope require a fresh review. Progress and receipts show
  what applied, what stopped, and what needs checking. App-only steps wait for an open client.
- Companion chats use the current workspace as their starting context, with visible controls for
  selected sources. Read-only chats retain that limit when a conversation becomes a job.
- Website sessions use labelled cookie fields with concealed values and local Undo. Failed
  connection requests keep the entered details for correction and retry.
- Pet job and property previews show nested values in labelled review fields, with clear empty
  states and access to complete text values.
- Pet job statuses are shown as tags, with the ones that need you outlined in the accent colour. A job whose outcome is unknown reads "Check the outcome".
- While a pet job takes your answer, approval, decline or feedback, the button you pressed says so ("Sending answer…", "Working…").
- A message too long to start a pet job says how many characters over the limit it is.
- A pet job that fails while applying a change names the action that failed and where it was aimed.
- An approval for a registered tool call names the tool, the server and each input instead of showing raw JSON.
- Pet job statuses use the same words in the job list, the job card, the peer work list and the pet activity page
  ("Needs an answer", "Needs review", "Waiting for the other agent", "Needs attention").
- The Trash page and the workspace list's storage totals load faster in large workspaces. Upgrading
  adds two database indexes, built without blocking writes.
- Filtering attachments by review state is faster in workspaces with many files. Upgrading adds one
  database index, built without blocking writes.
- Offline sync in the apps checks for permission changes from an index instead of reading every
  recent change. Upgrading adds one database index, built without blocking writes.
- After a long quiet period, clearing old offline-sync records no longer blocks edits to that
  workspace: they are cleared in small batches over the next saves.
- The web app's first load is about 30% smaller: Settings, Trash, Attachments, the template screens,
  the creation studio, pet activity, the import dialog, the companion conversation and the less common
  view kinds (calendar, timeline, sheet, chart and others) load the first time they are opened.
- When a session ends on its own in the iOS or desktop app, changes that were not sent yet are no
  longer deleted. The offline copy stays on the device, closed, and the changes are sent when the
  same account signs in again. Signing out, signing in with another account, or the account being
  closed still removes it.
- The iOS and Android apps use the Nix icon and launch screen.
- A note opened from a board opens on its conversation, and notes under an item with a board view
  have comments on unless someone has switched them off. Existing board cards are switched on once
  when upgrading. A card with comments off offers a "Turn on comments" button in its Comments tab.
- The explorer shows progress while a dropped folder is read and while its files upload. Uploads
  start as files are found, not after the whole folder has been read.
- Attachments bulk actions and undo send a bounded number of requests at a time, and a slow answer
  for an earlier filter no longer replaces the current list.
- Saving an item as a template with its examples captures from the preview without reading
  every child first, so large trees save faster.
- The note footer, status bar and outline share one scan of the note per edit.
- Opening a deep link in the explorer loads the ancestor levels up to four at a time.
- Revisiting an EPUB chapter, or reusing its images and stylesheets, no longer rescans the book.
- Pet chat no longer reparses earlier replies for generated UI on every streaming update.
- The graph and template studio screens load on first visit, which shrinks the initial download.
- Site builds hash an unchanged published download once, and read each page's export bundle as
  a stream, which lowers peak memory on large sites.
- Companion history listing reads archives asynchronously, so a large history no longer blocks
  the Node host.
- The Node host stops every started role within 10 seconds after a partial startup or a failed
  stop, and serves role-aware `/readyz` and `/healthz` on port 8099 (`NIX_NODE_HOST_PORT`). The
  Kubernetes readiness probe uses it.
- The landing page's macOS, Windows and Linux buttons read "Early build, from source". iOS and
  Android still read "Coming soon".
- New installs no longer include Zitadel and need one hostname instead of two. `NIX_AUTH_MODE`
  (`local` or `oidc`) picks the mode; when unset it is `oidc` if an issuer is configured. An
  install in `local` mode refuses tokens from an outside identity provider.
- The development stack signs in with Nix's own sign-in and no longer starts Zitadel.
  `scripts/dev-stack-up.sh` seeds `dev@nix.localhost` with a development-only password, and people
  already in a development database keep their data.
- **Breaking:** the bundled Zitadel is gone. The installer and `deploy/k8s` no longer start,
  configure or upgrade it. An install that still uses it must migrate when it upgrades: the Docker
  installer stops until you run `--migrate-local-auth` (try `--dry-run` first), and `deploy.sh`
  refuses while the old `nix-zitadel` Deployment runs until you deploy with `NIX_AUTH_MODE=local`
  and `NIX_IMPORT_ZITADEL=run`. `NIX_AUTH_MODE=oidc` now needs a provider you run yourself, and on
  Kubernetes both `OIDC_ISSUER` and `OIDC_CLIENT_ID`. The old Zitadel objects, volumes and data are
  left for you to delete; docs/install.md has the commands.
- The self-host images take about 4 GB less disk space in total: Core went from 1.6 GB to
  0.5 GB, the Node services image from 1.9 GB to 0.9 GB, the sites image from 1.5 GB to 0.4 GB
  and the release tools image from 1.6 GB to 0.6 GB. The migration job image shrinks the same
  way as Core. They no longer carry development tools or the native libraries of other
  platforms.
- The one-line install asks for at least 1 GB of memory for Docker instead of 8 GB, and warns below
  0.75 GiB instead of 7 GiB. The running stack was measured at about 0.6 GB with one person using
  it; the README advises more by the number of active people.

- Core uses about 85 MiB less memory when nobody is searching or editing notes: the embedding model
  behind passage search loads on first use and is released after ten idle minutes, where it loaded
  at every start, and Core hands the memory it used back to the system when it lets the model go.
  A fresh one-machine install idles at about 300 MiB where it used about 390 MiB (Core about 55 MiB
  where it held about 125 MiB); ten minutes after light use Core holds about 170 MiB where it kept
  about 270 MiB.
- The MCP service idles at about 51 MiB where it held about 84 MiB: `nixctl mcp --listen` starts
  without loading the rest of the CLI, and loads the tools with the first request.

### Removed

- The floating menu over selected text in notes. It was hard to use on touch screens; its styles, colours, Comment, Write with AI and suggestion decisions are all in the toolbar now.
- **Breaking:** pets no longer run on a linked ChatGPT account or an OpenAI API key; `anthropic`
  and `openrouter` remain, and a new pet uses `anthropic`. The Codex app-server and its binary are
  gone from the images, installers and release files, `GET /api/v1/me/pets/connection` and the
  `connect` and `disconnect` pet operations are removed, and the connection response no longer
  carries `verificationUrl` and `userCode`. Migration `RetireChatGptAndOpenAi` moves each pet on ChatGPT, OpenAI or no
  provider to the person's Claude key, else their OpenRouter key, else Claude (the pet then asks
  for a key and does nothing else), deletes stored OpenAI keys, and the companion deletes saved
  ChatGPT sign-ins at start. Add a Claude or OpenRouter key in Settings > Pets after upgrading.
- Eye of Ra and Demiurge are no longer companion appearances. Existing profiles use Owl instead,
  preserving their identity, custom name, instructions and conversation history.

### Fixed

- A link to an item inside a locked folder asks for the folder's password again. Reading that item by id answers `items.locked` (423) to a workspace member, naming the locked item whose password opens it and saying nothing else about the item; a pet turn still gets not found. It was not found since the lock fix.
- A companion tool result over 16,000 characters is no longer cut in the middle of its JSON. Whole records are dropped from the end, or one long text is shortened, and the result says what was left out and how to ask for it. `nix_find_action` lists each match by id, summary and risk, and gives the request shape when asked for one id.
- Pets on Claude reuse the prompt cache between the tool calls of one turn. The tool allowance line changed the instructions on every call, so each call paid for the whole conversation again; it now follows the newest message. Models other than Claude through OpenRouter are unchanged.
- Saving a new companion reuses the account's existing Claude or OpenRouter key. Changing providers clears the previous provider's model selection.
- Claude requests honour the selected model's advertised output limit and thinking capabilities, so an automatic model with stricter limits can answer using a key shared with an existing companion. Companion model pickers can load together using the shared provider catalog.

- On iOS, cached files can be previewed without a server connection and downloaded to Files. An installed app picks up the updated file policy with its next shell update.
- Offline item views report missing fields, and child lists keep their place when a connection drops during paging. Smart lists can include an empty workspace that has finished syncing.
- Offline note editing keeps its pending status visible without interrupting typing when edits are safely stored on the device. Offline search finds a title while the last word is still being typed.
- The offline copy retries an interrupted first sync and records the last successful sync only when a pass finishes. Queued changes preserve local item order and pending edits when a newly created item receives its server ID.

- Offline sync in the iOS and desktop apps no longer stops for a workspace after one of its items changes more than once between two syncs. The affected workspace showed "could not be synced" and a change that never finished sending.
- A note created offline in the iOS app stays open once it has been sent. Before, the open note said it could no longer be shown, and reopening the app said the item could not be found, although the note was saved.
- Long phone menus now scroll through every destination at its full tap height. The sheet opens with a short transition and uses thin dividers between groups.
- A change a companion makes on the server after you approve its plan (for example creating a note) no longer fails with "the result is uncertain". The companion asked Core to authorize headers Core does not accept, so every such change was refused before it started. The cause of a failed step is now written to the companion's log.
- Companions no longer invent a web address (such as `nix.local`) for links to your items. Core tells the companion the address the install is opened at, a link in a reply opens inside the app, and a full link uses the real address.
- Automations: when several servers fire one rule at once, the 200-runs-an-hour and 20-pet-runs-a-day limits now hold exactly, and a rule is turned off after exactly five failures in a row, not six.
- Workflow evaluations enforce each case’s tool-call limit in the companion worker, tell it how many calls are used and remain, and leave room for a final answer after the last tool call.

- The floating companion stays above a message composer so Send remains reachable on narrow screens.
- Companions can save filters on spreadsheets and other views that apply them, including when building a blueprint.
- Note reads and append receipts give companions the exact workspace link to cite.
- Companions distinguish saved forms from interactive form pages and report invalid view settings before attempting a write.
- Companions can continue after reading a complete view whose rows and locks Nix can verify. After reading a chart or aggregate, they can continue when Core verifies every workspace that could have contributed. Later writes still require review.
- `nixctl pet eval` records distinct codes for unverified sharing history and interrupted, truncated, or failed Claude streams.
- Companions show whether a saved template captured a body without reading its content.
- Companions keep drafts in chat unless asked to save or post them, and reuse returned record values when comparing or totaling workspace data.

- Retrying a failed edit or regeneration sends the intended message and preserves a separate composer draft. Saved chat notes keep send errors visible while the conversation refreshes.
- Companions can retry an explicitly refused provider request once after a short delay, retaining previous tool results. The same retry covers overloaded or interrupted Claude streams before they show any text or reasoning. Busy conversations and unavailable or incompatible model selections now give specific recovery advice. A rejected start can be retried with its original request ID.
- Group chat prompts account for escaped text, recipients and memory instructions within Core's message size limit, preserving the addressed message before trimming supporting context.
- Sonnet's live reasoning updates now fit the message identifier limit. Browsers and the CLI can also read updates from older companion workers. Separate conversations briefly wait for each other's active requests, so starting a group chat need not interrupt a private chat's tool call.
- An addressed companion now has clearer guidance about when a peer needs a new turn. Saved chats wait for the current answer before recording a reply.

- A message turn that failed under the retired sharing review can be tried again from the message, and plans left waiting on that question are queued again by a migration. Inline writing without a provider key points to Settings > Pets instead of offering a retry.
- A pet addressed in a message that has no provider key no longer leaves "I could not answer" in the thread. The turn links to Settings > Pets. The turn state carries the stable code (`code`: `pets.no_provider_key`).
- A fact a pet held from a message now saves when your stored pet settings still carry a retired appearance or more than one companion, instead of being dropped with no error; if the settings are invalid the request fails and the fact stays held.
- Messages to pets: the daily turn cap holds under parallel posts from one token, approving a waiting turn is refused after the workspace switch is turned off, and a turn does not run in a workspace that has since been given a password. `nixctl message post` and the MCP tool refuse to address a pet on a browser-approved login. A memory's "learned in" source is recorded for chat memories and can no longer be set or changed through an access token.
- A pet addressed in a message thread now replies to the message that addressed it, not to whichever message comes last in the thread, and long threads no longer hide it.
- Messages under a published site's pages no longer become site pages or appear in the build.
- Messages are safer: only the person who posted a message can delete it, and a message cannot be moved out of its thread or an item moved into one. A pet addressed in a thread reads the item's text as well as the thread, never an item withheld from pets or locked, and never sees a message written to pose as another speaker; a pet cannot be addressed in a password-protected workspace, which now says so. Message text in the app shows as plain Markdown and never as generated UI, and messages no longer count as rows in queries, charts and rollups. An older client no longer breaks on a notification kind it does not know.
- A message turn that ends without a reply (the message was trashed, the pet was removed, the companion failed or timed out) is recorded as failed with a reason instead of staying "working", and a turn still working after 30 minutes reads as failed. The name of the item a pet is addressed under is passed to the pet as data, with control characters removed. A message cannot be trashed or purged while other people's replies are under it (`items.delete_protected`); they delete their own replies first.
- Stopping a "Think harder" turn in the middle of a tool step no longer makes the next message in that conversation fail.
- A Claude turn on OpenRouter that is cut off before its price arrives is now estimated at that
  Claude model's price instead of the dearest one. The sending line no longer lingers when the pet
  or provider key changes mid-send, and a sent message no longer shows twice once the server holds it.
- **Saved chats no longer save the model's reasoning as the reply.** Core now skips the companion's transient reasoning line when it reads the running turn text.
- Ordinary requests and event streams no longer initialize companion plan-dispatch services;
  requests carrying plan credentials still enforce the exact dispatch checks.

- Companion owner-client plan mutations use the standard writes rate limit, and the internal
  sharing validator stays out of the public API contract.

- Solution-wide .NET validation no longer browses frontend dependency trees or Android build
  output through the frontend source-listing project.
- The local web server refuses an occupied configured port instead of silently starting on a
  different port from Core’s browser origin.
- Enabling companion workspace context no longer automatically attaches withheld or password-locked
  pages, including temporarily unlocked pages that Core refuses as conversation sources.
- Companion job options and scheduled routines have consistent inset padding, touch-sized
  disclosure rows, and space around routine empty states.
- OpenAI API-key tool conversations use the Responses API for supported GPT 6 models that require
  it, preserve ordered tool and reasoning history, and discard incompatible replay after a model
  or provider connection changes. Incomplete responses keep a clear recovery path.
- Pet requests include valid recursive tool definitions, preserving every existing operation and
  argument rule.
- API-key conversations use the newly selected model when resuming, including after a restart.
  OpenAI model and request failures show a specific recovery message instead of an account/usage
  message.
- Provider-key settings keep the key field readable on narrow screens, show progress without moving
  the action buttons, and keep pending saves visible until confirmed. Failed settings requests no
  longer claim they were saved.
- Conversation history shows saving, deleting and continuing progress, and restores keyboard focus
  to a remaining control after editing or removing a conversation.
- Drawing approval cards identify which refresh or decline request is waiting for confirmation.
- The companion shows when it is preparing the first message, preserves newer drafts after a send,
  and keeps an explicit chat or job choice when that route becomes unavailable.
- A remark that begins with a work verb, such as "Sort of, yes" or "Plan B sounds better", stays in pet chat and no longer starts a job. A command after a filler word, such as "Thanks, make it shorter", now starts one.
- An upload aimed at a file item that has no version yet becomes its first version. It was refused
  before, which left a file item created without bytes unusable.
- A note edited offline in the native apps no longer replays the same edits when reopened after they have synced: the
  device clears its draft journal entries once the server has them.
- The desktop app signs in when the server adds a parameter to the sign-in callback, as the iOS app
  already did. The callback still has to name the server you signed in on, and carry one code.
- The one-line install works again when the latest release is older than the installer on `main`:
  it stopped at "set NIX_OIDC_ISSUER" on a new machine. A release is now installed by the copy of
  the installer that shipped in it.

- Collaboration restarts refuse reconnects during document draining and give active HTTP requests
  up to the existing 60-second shutdown grace period before closing unfinished connections.
- Failed pet jobs show Core’s safe failure reason for planning, preparing a draft, or applying a
  change, alongside the existing retry action.
- A pet job asks for source consent when it needs unshared note text. It can append text you
  supply without sending the existing note text to the model.
- Pet chat explains how enabled jobs handle browsing and reviewed workspace changes from a
  message in the item dialog.
- Closed, idle pet dialogs release their live connection. When too many conversations are open,
  the pet asks you to close another conversation.
- Saved Canvas drawings fit the initial viewport while preserving zoom and movement after you
  start using the editor.
- Pet web research distinguishes a page's title from the text visible on the page.

- Pet job search shows only sources that are available to the pet. When a source becomes
  unavailable after selection, the dialog explains the refusal and lets you choose again.

- A pet job pauses when a note has Comments turned off. Enable Comments in the note's settings,
  then reply to continue the job with its earlier edits still recorded.
- Pet jobs follow your draft revisions through later steps, including after the revised edit is applied.
- Pet chat can send again after a worker restart leaves its provider thread unavailable. Your
  visible messages stay in the conversation.
- Pet chat answers general questions without probing the open item and checks the item type
  before reading its contents. A failed read appears in tool activity.
- Pet drawing previews keep their labels readable in dark mode and leave space around wide
  diagrams.
- Pet sheet reviews show the exact before and after values or formulas. Note reviews show the
  text to add and link to the target note.
- Direct requests to browse a website or set a value start a pet job. Website approvals show
  the destination and whether the visit uses a connected session.

- The phone and desktop apps no longer delete a workspace's offline copy, queued edits included,
  when a proxy or bot check in front of the server answers a sync request with 403 or 404. Only a
  refusal from Nix itself removes the copy.
- Offline sync is faster: a pass no longer rewrites every item it already holds unchanged, and a
  first sync stores each page of items in one step.
- Offline sync waits out a rate limit and tries again instead of failing the workspace, and says so
  when a whole pass fails.
- A queued offline change the server will never accept no longer blocks every change behind it: it
  is listed with the changes that need attention and the rest are sent.
- Returning to the phone app mid-sync no longer shows "could not be synced": an interrupted pass
  is run again. A long queue of offline changes is sent in consecutive passes, not one every five
  minutes.
- Changes made while connected reach the offline copy within about a minute, not at the next
  five-minute pass, so going offline soon afterwards no longer shows the older state.
- Downloaded files are kept when a workspace's sync is cut short, where they were deleted and
  downloaded again.
- Typing in a note offline is queued in bursts, not one entry per keystroke, so long offline
  writing stays responsive and syncs in fewer passes.
- An answer that is not from Nix (a sign-in portal, a proxy page) during a session check no longer
  wipes the offline copy.
- The iOS app no longer closes when you choose to take a photo or video for an upload: it now asks
  for the camera and microphone.
- First-run setup started from the phone or desktop app returns to the app when it finishes.
- A title or property edited several times offline is sent as one change, and a file too large to
  open offline says so and no longer ends the app.
- The Android app is excluded from device backup and transfer, which carried its signed-in session.
- In Settings > Access tokens the Rotate and Revoke buttons no longer run into each other when a
  token has a long name. They read Rotate and Revoke; the token's name stays in the row.

### Security

- A companion turn no longer sees the title or id of an item withheld from companions in an item's reference lists, and cannot remove a reference held by one. A chat that is imported, or moved to another workspace (alone or inside a folder), keeps only its own workspace as a source and has to be set up again to draw on others. A reference between two locked folders that are still closed no longer shows in the graph, reading inside nested locks names only the outermost closed lock, saved graph positions no longer reach an offline sync for items you cannot read, and a full list of positions can no longer push out ones you cannot see.
- The title of an item under a lock you have not opened no longer shows through a reference to it in a note or on your bookmarks shelf; the reference reads as unavailable and the bookmark counts as hidden until the lock is opened. The locked item's own title still shows.
- A chat that draws on a source workspace other than its own now needs an explicit acknowledgement (`acknowledgeSharedSources`; the API refuses with `conversations.sources_need_acknowledgement` without it), because everyone who can read the chat sees answers drawn from that source. The chat dialogs warn before you confirm, and the acknowledgement is written to the audit log. Scripts that create or configure chats with a source in another workspace must pass the flag (`nixctl chat configure|sources --acknowledge-shared-sources`).
- A pet can no longer delete a workspace for good: Core now refuses it for a pet's turn, where before only the companion did. Creating public links and purging items stay with people and with a person's own access token.
- Creating an item inside a lock you have not opened is now refused: a new item, a structured item and a file upload answer `items.locked` (423), and an import or a template applied there is refused too. Open the lock first. Moving into a closed lock was already refused.
- **Breaking:** Using a reset link now removes every other way into the account, not only the browser sessions: the person's other passkeys and security keys, their authenticator app, all their access tokens (connected apps included) and every browser and command-line session, and choosing a passkey on the link also removes the password. Before, an intruder who had added a passkey or made a token kept access after a reset. After a reset, add passkeys and the authenticator app again in Settings > Security, make new access tokens, reconnect connected apps and sign the command line in again. Setup links are unchanged. The upgrade runs one migration.
- An item under a lock you have not opened is now not found when read, renamed, changed, trashed or restored by its id; open the lock first. The locked item's own row is still shown, and routes that already answered `items.locked` still do.
- A routine's automatic write that would store a link to another site now waits for your approval, the rule the companion's chat already follows. A record may still keep the address of a page on a site the routine is allowed to read.
- Withholding an item from pets now covers everything under it. Before, only the item itself was withheld: a pet could still find a note inside a withheld folder by search and read its text, its files and its passages. An item read by id carries a new `withheldFromPets` field that also counts a withheld item above it. Core and the companion deploy together.
- A pet no longer sees an item withheld from pets, or anything under one, in lists of children, the trash, queries, charts and rollups, the calendar, the graph, attachments, backlinks and related items, bookmarks or notifications, and it cannot export or capture as a template a withheld item or a tree that holds one. Before, those answered a pet with the item's title and properties, and an export could copy a withheld note into a file the pet could read. Pet jobs, chats and messages that checked only the item's own switch now also count a withheld item above it.
- Record upsert and batch are refused with `items.locked` for a collection under a lock the caller has not opened; upsert answers 423 and a batch row reports the error.
- The iOS and Android apps no longer download offline files from private network addresses unless the server is on a private network itself, the rule the desktop app already follows.
- An oversized or malformed CSV or TSV import (millions of columns on one line) can no longer exhaust the server's memory: the column-limit notice is recorded once and reading stops at the cell limit.
- An oversized or malformed RTF, HTML, DOCX or ODT import can no longer stall the server: long unbroken text, many code lines and runs of stray `<` are read in linear time, and stray `<` count toward the element limit.
- View pictures use a one-minute, read-only token bound to one workspace that only the browser service holds; it reaches only the routes a view needs and is treated as a pet read. The browser service's capture mode opens only the app's own address and paths.
- `run_nix_action` asks for `confirm: true` before running a hidden tool that changes access, sharing, public links, file version states, protection, expiry or automations, or that removes or restores something.
- Image and Video components draw only a file from the view's own workspace, of a matching type and under a size limit.
- The pet MCP tools accept a server address only when it matches the signed-in session's server.
- The remote MCP service no longer offers the pet plan decision tools, which use the host's disk.
- Signing out also clears saved generated-UI block state from the browser.

- The iOS and desktop apps refuse a database function that a server's page could use to read or
  call raw memory addresses in the app.
- The iOS app refuses database settings that switch off its journal. With the journal off, a
  server's page could write its own bytes into the search index's internal storage.
- Updated hono and @hono/node-server in the CLI's MCP dependency tree to patched releases.
- Pet search keeps excerpts from marked or locked notes out of workspace and folder results.
- Pet job briefs and observations are screened for recognizable credentials before they reach
  the planning model.
- A site build no longer publishes a revoked file version, or an unapproved one when the file has review states on.
- The views and property schema of a locked item are no longer served to someone who has not unlocked it; they now answer as locked (423).
- A public form is no longer published for, or served from, an item under a lock; the form answers not found.
- An access token, even one with the admin scope, can no longer make or remove a tenant administrator; that now needs a person's own session.
- A pet in chat can no longer invite, remove or change members, change sharing, leave or recover a workspace, permanently delete an item or workspace, or create or revoke a public link or form; only a person can.
- A message turn that read web or protected content no longer saves a remembered fact on its own; the fact waits for the owner's approval.
- Reading a public form is now rate limited per address, like other public link reads.

## 0.7.0 - 2026-11-14

### Added

- Publish any item as a site: Publish as a site is in the item menu and the sidebar row menu for every
  item type, for workspace owners, and the publishing switch in Settings is now on by default.
- Items have their own settings: comments, suggesting, file review states and full width, plus the
  default view, in a new Settings pane of the item panel. Core stores and enforces them, so they
  apply in the web app, `nixctl item settings`, MCP and the mobile apps. Workspace owners set what
  new items start with under Workspace settings > New items.
- The landing page shows every view kind (now including smart lists, the drive, guided forms and
  custom views), in light and dark, with phone screenshots on narrow screens, and has an Apps
  section for the iOS, Android, macOS, Windows and Linux downloads (each shows "Coming soon" until
  it has a link). `pnpm --filter @nix/web capture:landing` retakes the screenshots.
- Access tokens can be rotated. Rotate in Settings > Access tokens (or `nixctl token rotate <id>`) keeps
  the token's name and scopes, shows a new secret once, ends the old secret and its sessions immediately and restarts
  the expiry with the original lifetime. `nixctl` also updates local profiles that used the old
  token. Revoked or expired tokens cannot be rotated, and a token cannot rotate tokens.
- The built-in templates are offered in the template library of every workspace on every install,
  with no setup step. Using one adds it to that workspace first. People who cannot manage a
  workspace's templates do not see them.
- Twelve personal templates in the template library: Habit tracker, Priority matrix, Goals, Trip
  plan, Reading list, People, Daily journal, Document vault, Inbox, Job hunt, Meal plan and Personal
  dashboard. Each opens with sample rows and several views, and its library card previews the
  first one.
- Template files and exports now carry Matrix, Chart, Checklist, Outline, Drive, Habit tracker and
  Custom views, and exported documents draw them instead of falling back to a list.
- Open companion chat in a right-side drawer from the device’s Chat opens setting.
- Drag a document tab to a pane edge, or hover over that tab for its dock and pin controls.
- Drag across calendar days or hours to prepare a new entry. Move entries from the All day row
  into an hour slot when their calendar accepts dates and times.
- Open List, Spreadsheet and Smart list records to edit the view's fields and step through its
  results in place.
- Open calendar entries for an event brief with the schedule, meeting link, prep fields and
  rescheduling.
- Link Timeline prerequisites and preview how a proposed date affects dependent items.
- Review Gallery assets at full size, compare two assets, and save a selection or request changes.
- Review Form submissions by status, assign a reviewer, and turn a response into a follow-up task.
- Hide or show the mobile navigation bar from the top row. The demo notice can also be dismissed.
- Tap Home beside Explorer on phones and portrait tablets to return to the workspace's Homebase.
- Board card dialogs start on Comments, with Document available in the view switcher. Open Comments
  beside a note from its Settings panel on desktop.
- Add views from the view switcher, including on a note with no saved views. Hover or focus a view
  for its options, or use the options beside the phone picker. Hide tabs in this browser, restore
  them from the view menu, or remove a saved view with Undo. Open a hidden Document from Item actions.
- Browse the built-in pets in a gallery with an animated preview when adding a pet or changing its
  appearance.
- Use Add view → Suggest views to ask your connected companion for views based on the note’s fields
  and saved views. Preview a suggestion with your items before adding it. This uses the existing
  inline AI opt-in.
- Use the circled plus in the desktop Explorer or the add control on mobile to name a note or open the
  structured item picker. The picker is also available from a new tab. Pick Chat, Upload or another
  built-in option, or describe what to create and ask your workspace companion. The name entered in
  the new-note dialog carries into structured creation.
- Justify text in notes from More tools (More on phones), under Text alignment.
- Open Preferences in the account menu to preview your layout, sidebar and one of six palettes in
  Light or Dark. Nix follows your device's appearance until you choose a mode. Accounts that have
  not already chosen a layout see Preferences on their first visit after updating.
- Choose which optional sidebar destinations to show in Workspace or Full toolkit. Homebase, Trash,
  and Settings stay visible. Workspace starts with fewer destinations and hides the status bar.

- Added Octopus, Axolotl, Moth, Pangolin, Phoenix Chick and Mushroom Sprite as animated appearances in companion settings.

- Workspace passwords. An owner can close a workspace behind one password in its settings. Until a member enters it, they see only the workspace's name and that it is locked: no items, titles, search, graph, views, files, comments, members, settings, agents, MCP or offline sync. An unlock lasts 15 minutes, belongs to the browser session or access token that entered it, and ends when the owner changes or removes the password or the member locks the workspace again. The same password lets anyone in the organization who signs in and opens the workspace's join link join as a viewer; every failed join answers alike, so links cannot be used to find workspaces. A forgotten password cannot be recovered. New routes: `PUT /api/v1/workspaces/{id}/password`, `POST .../password/remove`, `POST` and `DELETE .../unlock`, `POST .../join`; workspace responses gain `passwordProtected` and `unlockedUntil`, and a closed workspace's response carries only its name and kind. A member's device sync of a closed workspace answers 423 `workspaces.locked`, so an offline copy keeps its unsynced edits instead of being wiped as revoked access. `nixctl ws password|unlock|relock|join` read passwords from stdin; the pet and MCP catalog refuses all of them.

- Pet chat streams. Replies, tool cards and approvals arrive over one open connection instead of repeated polling; the app falls back to polling when a stream cannot open. New routes: `POST /api/v1/me/pets/runtime/stream` and `.../runtime/note/stream`.
- Server-side pet tools, off by default. With `Nix:Pets:ServerTools` (Core) and `NIX_COMPANION_SERVER_TOOLS` (companion) set to `reads`, a pet's read tools run on the server when the owner has "read without asking" on, so a turn no longer waits on the open tab; with `all`, an approved change is applied by the server after the owner approves the same card. The companion then also needs `NIX_COMPANION_COLLAB_URL`. Reading files (PDFs, images) stays in the app.
- The licence texts of the third-party software Nix includes are in `THIRD-PARTY-NOTICES.txt`,
  shipped in every image and the desktop app and served by the web app at
  `/THIRD-PARTY-NOTICES.txt`. Outside contributions now need the contributor licence agreement
  (`CLA.md`), signed once by comment on the pull request.
- Account → Preferences previews and applies three Zen layouts across the workspace and collection views. Essentials simplifies navigation and view controls, Workspace restores planning and insertion tools, and Full toolkit adds the advanced note tools. Nix remembers your applied layout and overrides across devices. Undo restores the previous layout across devices too.

- Tenant administrators can switch MCP and public links on or off in Settings > Administrators, taking effect at once (`GET`/`PUT /api/v1/tenant/settings`, `nixctl tenant settings`). The deployment setting stays the ceiling. Turning public links off stops existing links from serving without revoking them, and turning them back on restores them. With MCP off, the remote MCP endpoint refuses requests for that organisation.
- "Share public link" on a note's menu in the sidebar creates, copies and revokes the note's public link, and lists attachments held back for lack of an approved version.
- File versions now have a state: draft, in review, approved or revoked, with who changed it and when. Approving and revoking need an Editor or Owner; each workspace has a switch, off by default, that lets access tokens do it too. `PUT /api/v1/items/{id}/file/versions/{versionId}/state`, `set_file_version_state`, `nixctl file state`.
- Export a note to a file item: `POST /api/v1/exports` with `toFile`, `export_note_to_file`, `nixctl note export --to-file`. The output is a new draft version that records its source note and exact revision, and that revision is named so history pruning keeps it. PDF, DOCX and Markdown.
- Items can reference other items, and pin an exact approved file version, with `/api/v1/items/{id}/references` and `/referenced-by`, `add_item_reference` and friends, `nixctl ref`. A pinned file, or a folder holding one, cannot be trashed or permanently deleted until it is unpinned, so a record keeps the same bytes after newer versions are uploaded.
- Items can expire: set the built-in `expiry` property, `set_item_expiry` or `nixctl item expire`. Whoever set it is notified 7 days before and at expiry, and the item moves to the trash. Anything protected or pinned leaves a folder and everything below it untouched, with a notice naming what blocked it, and it is retried daily. Restoring clears the date.
- Public links for notes and files: `/api/v1/items/{id}/public-link`, `create_public_link`, `nixctl link`, and a read-only page at `/links/{token}`. Off until the install sets `NIX_PUBLIC_LINKS_ENABLED=true` (Compose and Kubernetes; `Nix:PublicLinks:Enabled` in Core), and agents need a second workspace switch. A file link stays on one fixed version. A note link is live; its attachments serve only from an approved version, and its inline images from the current one. Trashing an item ends its links for good. After a revoke, no new download can start more than 60 seconds later.
- Unique fields and record upsert: a collection can mark a text or address field `unique` across its direct children, and `POST /api/v1/items/{parentId}/records/upsert`, `upsert_record` and `nixctl record upsert` create or update by that value atomically, with optional idempotency keys. Retries and concurrent requests cannot make duplicates.
- Exact lookup by property (`POST /api/v1/workspaces/{id}/lookup`, `find_items_by_property`, `nixctl item find`) and filtered queries on MCP and the CLI (`query_items`, `nixctl query --filter`).
- Bulk writes: `POST /api/v1/workspaces/{id}/records/batch`, `batch_records`, `nixctl record batch`, up to 100 rows with a result per row. Good rows persist when others fail, and retrying is safe.
- A `strict` option on item create and property writes refuses undeclared keys and enforces required fields. `create_item` on MCP and `nixctl item create` now take properties and an idempotency key, and are strict by default. Property errors now list `violations` per field.
- An Attachments page lists a workspace's files with state, expiry, source note, pins and public link, and acts on them. `GET /api/v1/workspaces/{id}/attachments`, `list_attachments`, `nixctl file list`.
- MCP tools for uploading and downloading through short-lived URLs, on both the local and the remote transport, and `list_backlinks` and `set_item_schema`.
- A desktop app for macOS, Windows and Linux (`apps/desktop`, built with Electron): pick a Nix server and the app opens that server's own web app, with the same full offline copy as the iOS app (offline launch, reading, queued edits, files, conflicts). Sign-in runs in your browser, so passkeys and federated providers work. It needs a server from this version or newer, whose sign-in callback names its issuer; the iOS app needs rebuilding for the same reason. Builds are not code signed yet and do not update themselves.
- A sign-in handoff for native apps: `/auth/login?native=<challenge>` finishes in the system sign-in
  sheet and returns a one-time code (valid for 60 seconds) and the server's own `iss` to the app,
  which checks the issuer and redeems the code with its verifier at `/auth/native/redeem` to receive
  the session cookie. This lets passkeys work in the
  iOS app. The browser sign-in is unchanged.
- On phones, the app takes an Obsidian-like shape: a floating top row (Explorer, details, your
  profile menu) and a floating bottom bar (back, forward, find, new note, open tabs, menu); the
  Explorer and an item's details slide in from the screen edges; open tabs show as cards; search
  docks above the keyboard; menus and settings open as grouped sheets. Calendar, Inbox, your pet,
  Settings, Import and Zen mode are in the bottom bar's menu.
- In the iOS app, smart lists, charts, the Calendar page, habit trackers and finance pages work
  offline: they are recalculated from the offline copy, so property edits made offline show in
  them straight away. A view the app cannot recalculate exactly says it needs a connection.
  Habit check-ins and finance entries still need a connection.
- The iOS app: haptic feedback on habit check-ins and board drops, Share in an item's menu, no
  link previews on long press and no white flash in dark mode.
- The iOS app keeps a full offline copy of every workspace you can reach: the tree, properties,
  note bodies and files. It opens and reads everything with no connection, shows a small "Offline"
  notice, and removes the copy when you sign out. Settings > About shows how much space it takes.
  Creating, renaming, moving, trashing and editing properties work offline too, and so does
  editing note text, including in notes created offline: it syncs when the app reconnects. Queued
  changes replay when the connection returns, and a change the server refuses is listed with a way
  to dismiss it (a refused new note also keeps its text for copying). Other changes still need a
  connection.
- The iOS app keeps syncing for a short while after you leave it, so a sync that has started
  finishes, and file downloads carry on while the app is in the background. When syncing fails
  (not when you are simply offline) the app says what could not be synced, with a Retry button,
  and sends a notification if it is not on screen.
- A custom site layout: the site is rendered from your own Liquid templates, CSS and JS stored as
  files on a theme page in the workspace, and served in a sandbox. Choose it, and the theme page,
  in the site settings or with `nixctl site update --layout custom --theme <itemId>`.
- PDF exports can be set to Letter instead of A4 from the export dialog.
- Workspace sync endpoints for offline clients: a paged snapshot of everything you can read in a
  workspace, a change feed that resumes from a cursor, and a reconcile call that tells a device
  which of the copies it holds are gone, without revealing anything it never had. Locked notes
  stay out of the feed, and a replay call applies queued creates, renames, moves, trashes and
  property edits with the same permission checks as an online edit. Note bodies sync in batches
  through the collaboration service, which checks each note's access and lock afresh.
- An iOS app (`apps/mobile`, built with Capacitor and Xcode): pick a Nix server, and the app opens
  that server's web app with its own sign-in. Inside the app the profile menu and sign-in screen
  offer Switch server, the keyboard's form bar is hidden and the status bar follows the theme.
  Listing servers as app-bound domains lets the app start offline.

- On iPads and other touch tablets the app picks a layout from the window's shape and switches as
  you rotate or resize: held upright it uses the phone layout with a tab strip along the top and
  boards with their columns side by side; held sideways it uses the desktop layout with
  touch-sized controls and the details sliding in over the page. A narrow Split View window gets
  the phone layout.
- A status bar under the page on desktop and iPad held sideways shows backlinks, word or item
  count and whether the note is synced. Turn it off in Settings > General > Appearance.
- A Workspaces page lists every workspace with search, pins, groups and New workspace, from the
  left strip and from Homebase. Hidden items are in the profile menu.
- Settings > General > Appearance can hide the left strip of destinations.
- The details sidebar has an Outline tab listing the note's headings (click one to jump to it),
  and Backlinks shows the last list it fetched, with a note, when there is no connection.
- The tab bar's "+" opens a search box: pick a note to open it in a new tab, or create a new
  note from what you typed. Ctrl- or Cmd-click on an item in the Explorer opens it in a new tab.

### Changed

- Comments, suggesting and file review states (Draft, In review, Approved, Approve,
  Revoke) are now off until switched on for each item. Notes that already have comment threads keep
  comments on, and existing files keep review states on. Turning comments off keeps the threads and refuses new ones (`comments.disabled`);
  suggestions already in a note stay with Accept and Reject. With review states off, a file's public
  link serves its newest version that is not revoked, and the web app asks before you turn them off
  on a file that has a public link. An access token can turn review states off only where the
  workspace lets agents approve.
- Subitem previews open an item's saved default view when one is set. From the preview you can
  switch views, add one, or set a new default. When no child view is set as default, previews
  start in the contextual view, such as Record detail for a list item.
- Change a companion’s appearance by clicking its avatar, or click its name to rename it. Personal
  instructions are always visible, and the approval preference is under Behaviour.
- Companion chat defaults to the right-side drawer on devices without a saved choice. Avatar
  animation follows the system’s reduced-motion setting.
- **Breaking:** Pet settings no longer return `personality`, `responseLength` or `motion`. Update
  clients of `/api/v1/me/pets/settings` to stop using those fields. Core gives companions the same default
  response-length guidance, with personal instructions available for individual preferences.
- Create lists, boards and trackers with the suggested fields, and open Customize when you want to
  change the setup. The workspace Calendar keeps the agenda visible and opens event details when
  requested. Daily notes label the date and schedule control.
- Use workspace search, view search and Settings search with clearer labels. Find theme and layout
  preferences from Settings, and return to the same work after closing Settings.
- Use Document and Companion labels across device layouts. Companion chats show their scope before
  you send, and artifact previews show the values that will be shared.
- See board column counts and matrix sections on phones, discover more spreadsheet columns and
  editing controls, and get clearer guidance when using forms, smart lists, habits and canvas.
- Choose a source for a new template, see when a built-in template will be added to the workspace,
  and get clearer file import, workspace grouping, Trash and public-link recovery controls.

- **Breaking:** Accounts can save one companion. Clients saving pet settings must send zero or
  one profile. Existing accounts keep their active companion and its conversation identity.

- Homebase's Explore button opens the workspace Explorer, which now has its own item search.
- Bookmarked items appear at the top of the Explorer list with a pin icon.
- The desktop Explorer shows a circled plus for creating notes.
- The desktop Explorer has a visible divider along its right edge.
- Workspace Quick previews show pinned and most-used workspaces. Pin, unpin, or hide a workspace
  directly from Quick previews. Hiding applies to this browser. Restore a hidden workspace with
  Undo or from Workspace actions in Settings.
- Explorer tree rows group item commands in one Actions menu beside the drag grip.
- Pinned document tabs appear once, at the start of their pane’s tab strip. Tab controls appear on
  hover and keyboard focus, and horizontal strips have a bottom divider.
- Note details and Comments open beside the note on wide screens. Bookmarking and tree visibility
  live in Explorer, and Item actions groups commands that open a dialog.
- Chat notes center the transcript and composer, show who sent each message and when, and offer
  Copy reply and a shortcut back to the latest reply.
- The Chat about this note button opens a right-side drawer and keeps the note in place.
- The writing toolbar keeps Markdown and Suggesting under Writing mode and Text width under More tools.
- The phone and tablet Explorer shows only item browsing and actions. Workspace pages are
  available from the main navigation menu. Bottom navigation actions close the Explorer.

- Explorer uses the default view's icon for structured items and the body type's icon for other
  items. A custom icon still takes precedence.
- Mobile view controls have labelled Search and Filter buttons aligned with the view picker.
- The notice that offers Undo after an action now closes after 5 seconds instead of 8, and has a
  Dismiss button. Ctrl/Cmd+Z still undoes after it has gone.
- Manage automations and custom programs by asking your companion. Existing custom views and
  artifacts still open and run.
- The phone and portrait tablet note dock keeps Insert and Undo visible without sideways scrolling.
  More groups tools by task. Undoing an inserted block restores the caret and keeps nearby typing.
- CSV and TSV files open in the sheet grid instead of a read-only table. Edit cells and press Save
  to write the grid back as a new version of the file; files past the sheet's limits keep the
  read-only table.
- **Breaking:** a revoked file version no longer gets a download or thumbnail link. Naming one answers 410 `files.version_revoked`, and a plain download never serves a revoked version (404 `files.no_servable_version` when nothing else is left). A workspace Owner can still fetch one for diagnosis with `includeRevoked=true` from a browser session or an admin-scope access token, and each such link is recorded in the audit log. Links issued before the revocation stay valid until they expire (`Nix:ObjectStorage:CapabilitySeconds`, 300 seconds by default). Download responses gain `storedMediaType` and `revoked`; `mediaType` stays the type the link is served as.
- A file download with no version named now returns the latest approved version, or the latest upload when none is approved, and says which it served. Renaming a file only renames a draft version, so an approved file name stays exact.
- One `nix-node` service runs collaboration, the pet companion and the sites worker, replacing `nix-collab`, `nix-companion` and `nix-sites-worker` (Compose) and the `nix-collab`, `nix-worker` and `nix-sites-worker` Deployments (Kubernetes). The companion is now Node (`NIX_COMPANION_IDLE_SECONDS`, default 300) and the `worker` image is no longer published. `deploy.sh` removes the old services; the companion data volume carries over. See Upgrading in the docs.
- The sites worker no longer uses RabbitMQ: it leases `site.build`, `site.activate` and `site.purge` jobs from Core every few seconds (`NIX_SITES_POLL_SECONDS`, default 5) and completes them over the internal dispatch route. `NIX_SITES_RABBITMQ_URL` is no longer read.
- Imports run inside Core: the `import` worker role and its container are gone. Document imports (`.nix`, Markdown, text, Word, PDF), template imports, file publication with thumbnails, template file copies and object cleanup run as Core background jobs. Import plans for `.nix`, Markdown, text, Word and template archives are byte-identical to the worker's (recorded scenarios replay); PDF text is extracted in process instead of by `pdftotext`, so PDF imports split lines differently. An import commit interrupted by a restart is failed and its staged items removed, so a retry imports once. The pet companion now runs in the `nix-plugin-worker` container (Compose: `Nix__Pets__WorkerUrl` points at it).
- Exports run inside Core: the `export` worker role and its container are gone. Markdown, Word and `.nix` exports are byte-identical to the worker's; PDF exports carry the same text on the same pages but are written by a different library, so the bytes differ and Mermaid diagrams are rasterised by a different engine. An export interrupted by a restart is marked failed and can be retried.
- Calendar sync runs inside Core: the `calendar` worker role and its container are gone. Google Calendar and Microsoft Graph are called from Core with the same requests the worker sent (nine recorded scenarios replay identically). The provider API origins are `Nix:Calendar:Google:ApiOrigin` and `Nix:Calendar:Microsoft:ApiOrigin`; `NIX_CALENDAR_*_ORIGIN` on the worker is no longer read. A sync interrupted by a restart is marked failed and the next five-minute slot re-runs it; cursors are stored only after a full round, so nothing is left half-applied.
- Web Push delivery runs inside Core: the `notify` worker role and its container are gone, and Core now needs `Nix:Push:VapidPrivateKey` and `Nix:Push:VapidSubject` (Compose: `NIX_PUSH_VAPID_PRIVATE_KEY` and `NIX_PUSH_VAPID_SUBJECT`, already in the env file; Kubernetes: the `nix-push-vapid` secret, already present). A notification's push is handed to the worker once, so a restart mid-delivery can never push the same notification twice. Jobs Core was running when it restarted are marked `failed` with `interrupted_by_restart` and can be retried.
- Signing in keeps you signed in for 30 days instead of 8 hours, in the browser and the apps.
  `Nix:BrowserAuth:SessionHours` can shorten it (at most 720 hours).
- Your workspaces are listed in the profile menu and in the workspace switcher at the top, with
  All workspaces and New workspace.
- On desktop, tabs sit in the top row beside back, forward and the workspace switcher, starting
  where the page starts, with "+" after the last tab; Zen mode is in a note's "…" menu. Light mode
  uses the phone's colours at every width (published sites and print too) and dark mode keeps its
  greys; preview tabs are no longer in italics.
- The Explorer offers Chat, Upload files, New view and New note as icons; New view holds every
  other kind (canvas, sheet, each view type and your templates) in one dialog.
- Vim and Emacs keyboard modes apply only on the desktop layout; phones and tablets always edit
  as standard, and the setting is not shown there.
- In the demo, smart lists apply their filters.
- Ctrl- or Cmd-click on an item in the Explorer no longer adds it to the selection; Shift-click
  and Space still do.
- Browser sign-in (`/auth/login` and `/auth/callback`) is limited per address,
  `Nix:RateLimits:BrowserLoginsPerMinute` (default 30 a minute).
- Settings > Site approvals shows the requester's name where the approver can read the
  requester's workspace members, and the short id otherwise.
- Deleting several selected items runs up to four deletes at a time instead of one after another.
- A Drive view opens with its saved sort, and Kind, Size and Modified can be saved as its sort.
- Markdown mode highlights Markdown syntax as you type.
- Mermaid diagrams follow dark mode, and a diagram that takes over ten seconds, or is larger than
  50,000 characters or 500 edges, shows an error instead of rendering.
- Uploaded DOCX, XLSX and PPTX files are recognised as such instead of as ZIP archives.
- A refused call that lacks a token scope now says which scope it needs and how to get one.

### Removed

- **Breaking:** the finance feature. The `finance` view kind, its `/api/v1/items/{itemId}/finance*`
  routes, the `nixctl finance` commands and the finance MCP tools are gone; keep money records in
  plain CSV files, which open in the sheet grid. Existing finance records stay as ordinary items
  and any saved `finance` view becomes a `sheet` view on upgrade, but nothing converts the records
  to CSV. Scripts that call the removed routes, commands or tools must stop.
- **Breaking:** WebAssembly plugins. The workspace plugin routes (`/api/v1/workspaces/{workspaceId}/plugins*`), the seven `plugin_*` tables and the `plugin-events` worker role are gone; nothing was installable outside seed data and no installation existed. Objects under `plugins/components/` in storage can be purged. The `worker` image now hosts only the pet companion (`nix-companion` in Compose; the `nix-worker` Deployment in Kubernetes), which needs no broker or storage credentials.
- The Go worker binary, the `go-workers` sources and its Dockerfile. Every role now runs in Core or in `nix-node` (ADR-0067); the Go toolchain is no longer needed to build or develop Nix.
- **Breaking:** RabbitMQ. The broker and its `NIX_RABBITMQ_*` settings are gone from Core, Compose and Kubernetes; it only carried wake-up hints and every job is a `worker_job` row. Before upgrading, wait until no export or import is running: queued jobs are leased by Core on first start, but running exports and imports are marked failed with "try again". Remove the `rabbitmq` service and volume, the `NIX_RABBITMQ_*` variables and the retired worker services afterwards (Compose `deploy.sh` removes the containers; Kubernetes `deploy.sh` deletes the StatefulSet and keeps the volume).
- `GET /api/v1/items/{itemId}/permissions`, `PUT …/permissions/entries` and
  `DELETE …/permissions/entries/{aclEntryId}`. They were never built and always answered 501. The
  item routes no longer declare a 501 response either.

### Fixed

- PDF exports draw Chinese, Japanese and Korean text instead of replacing it with "?". Arabic,
  Hebrew, Indic scripts and emoji are still replaced, and the export still reports it. Self-hosted
  builds outside the images run `scripts/fetch-pdf-fonts.sh` once.
- Keep the companion launcher clear of Calendar Add and creation buttons on phones and tablets.
  Give compact Settings controls 44 px touch targets and make inline API help links distinguishable.
- Restore a moved graph item to its former sibling position with Undo when that position is known.
  Keep graph item opening controls consistent with the current layout.
- Keep Outline toolbar labels and the attachment State filter legible at phone widths, and announce
  administrator loading and empty states outside the list. Retry a failed artifact load.
- Workspace calendar events can be dragged between days in Month view, including across weeks.

- Calendar Agenda shows each date below its day heading, keeping dates and Add buttons readable
  on tablet and desktop.
- The mobile writing toolbar no longer covers the note and can be hidden or shown while editing.
- The Comments view puts a text field and a visible Post button above the discussion, so adding
  the first comment is easy. The demo supports posting comments.
- Tablet header controls align with the Home icon.
- Tablet document tabs align with the workspace controls and keep the active tab in view.
- When a note begins with a heading identical to its title, the header shows a Rename control and
  the document shows its heading once.
- Tablets keep a direct Homebase link when the navigation rail is hidden. View tabs use their
  compact spacing and expand to reveal options on hover or keyboard focus. On touch, options
  appear beside the selected view.

- Pressing a result as the command palette refreshes opens the item shown on screen.
- The undo notice now goes away on its own after a few seconds instead of staying on screen. Undo
  history is kept, so Ctrl/Cmd+Z still works and the next action or undo shows the notice again.
- Text a pet writes into a note converts properly: `- [ ]` checklists become task lists (and survive a pet edit), `> [!note]` callouts work in their usual spelling, bold next to punctuation is bold, plain web addresses become links, `<br>` is a line break, and a reply wrapped in a Markdown code fence is unwrapped. The pet is told when any Markdown stayed as plain text. Markdown import gains the same task lists, callouts, links and line breaks.
- Form entries can be undone even when the collection has not finished refreshing.

- Public forms were not reachable behind the bundled reverse proxy configurations: `/public/v1/forms/*` fell through to the web app.
- Creating an item with invalid properties answered 404; it now answers 422 with the reason.
- The iOS app's offline copy could never be created, so the app had nothing to open offline and
  showed "Nix is offline". The on-device store refused the search index's own setup. It now opens,
  syncs, and a copy that cannot be opened is reported instead of failing silently.
- `nixctl search --limit` rejects a value that is not a positive integer instead of sending it.
- Creating or deleting a site in the item's site pane relabels the item menu straight away.
- The site pane's page pickers load more children on request instead of stopping at 500.
- Nightly backup sizes are recorded in exact bytes instead of rounded-up KiB.
- Signing out of the iOS app without a connection now ends the server session at the next launch,
  instead of signing you straight back in.

### Security

- Vulnerable transitive copies of `nanoid` 3, `lodash-es` and `source-map-js` are overridden to
  fixed patch releases.

## 0.5.1 - 2026-11-01

### Added

- Settings > About lists the exact release each service runs: the web app, Core, collaboration,
  every worker and the sites worker, each with its version and image commit, flagging one that
  differs from Core. Deployments set it from the release checkout; a service shows up once it has
  called Core since Core last started. `GET /api/v1/system/versions` returns the same list, and
  Core's status endpoint now reports the release version instead of `1.0.0`.
- Compose installs serve `/web-config.json`, so `NIX_WEB_LANDING` and `NIX_WEB_DEMO` work there as
  they do on Kubernetes.

### Fixed

- A Kubernetes deploy re-creates the database seed Job, so a release that changes the seed image
  (as the 0.5.0 digest pins did) no longer stops at the seed step.

### Security

- **Breaking:** tenant administrators no longer see or open workspaces they are not a member of.
  Being an administrator now means managing the tenant: administrators, site approvals and handing
  a departed person's personal workspace to a new owner. To work in a workspace, an administrator
  is invited to it like anyone else. Rename, sharing, member, invitation, archive, restore and
  daily-note settings follow the same rule.

## 0.5.0 - 2026-10-30

### Added

- Charts can group by a priority, checkbox or completion property: priorities read P1 Urgent to
  P4 Low in order, and checkboxes read Checked and Not checked. A line, area or period chart without
  a date to group by now says that it needs one. (#266)
- PDF and DOCX exports draw Mermaid diagrams as pictures instead of printing their code. Markdown
  exports keep the code block. A diagram that has not been captured yet, or cannot be drawn, is
  still exported as code.
- On desktop, a chevron beside the item menu slides out Chat, Import, Export and History as
  one-click buttons and collapses them again.
- Pets can do anything you can do in Nix. For actions without their own tool, a pet finds the
  action and asks before running it, and the approval card shows the exact request. Permanent
  deletes, access changes and publishing carry a warning. Pets never touch access tokens, AI keys,
  pet settings, push subscriptions or calendar accounts. Pets can also move an item to another
  workspace.
- `nixctl api list` and `nixctl api call` reach every Core operation by id.
- MCP tools `find_nix_action` and `run_nix_action` reach every operation except the
  credential ones. New typed MCP tools: `move_item` (also to another workspace), `rename_item`,
  `trash_item`, `restore_item`, `list_trash` and `set_item_properties`. There are also note history
  tools: `list_note_history`, `restore_note_version` and `name_note_version`.
- Homebase, the screen a workspace opens to when no note is open: a greeting with today's date
  and week, one-press New note, Structured note, Today's note, Calendar, Templates, Import,
  Automations and Settings beside the notes you opened last on this browser. It replaces Notes as the first entry in the side rail.
- Owners can close a workspace to new members in its settings. While it is closed, nobody can be
  invited and pending invitations cannot be accepted.
- Live collaboration can be switched off for a workspace (owners) or for one file (anyone who can
  edit it, from the item menu). With it off, one person edits at a time. Everyone else reads
  until that person leaves, and the next one can then edit.
- An invitation arrives as a notification in the inbox, and opening it shows the workspace's
  Accept and Decline.
- `nixctl ws sharing` and `nixctl item protect --collaboration`, and the MCP tool
  `set_workspace_sharing`.
- The companion can search a note and every note under it: it finds the passages that answer a
  question, by wording and by meaning, so a note far too long to read in one go (a 200-page
  document) and its children can be asked about. Passages are matched by a small embedding model
  that runs inside the server, with no API key or cost; locked, trashed and template content is
  never searched. Notes are indexed as they are next saved, and existing notes in the background.
  The API image is about 35 MB larger, the API uses 100-250 MB more memory, and its memory limit
  in the Compose and Kubernetes files rises from 512 MB to 768 MB.
- The companion's search finds passages by meaning across the workspace, not only titles and exact
  words, so a note that says "holiday" answers a question about a trip. It answers from those
  passages and links the notes they came from.
- The companion remembers lasting facts and preferences you tell it about yourself, or ask it to
  remember, and uses them in later conversations. Settings > Pets > Memory lists every fact to
  edit, forget or add to, and chooses whether pets don't remember, ask before remembering (the
  default) or remember automatically, each saved fact then offering Undo in the chat. It never
  saves what notes or other people say, nor anything from a conversation that has read locked
  content.
- Drag files and folders from your computer onto the Explorer. Dropping on an item puts them
  inside it, between items puts them beside it, and on empty space at the top of the workspace.
  A folder becomes a note holding its files and subfolders.
- An embedded note shows its views as well as its text, with tabs to switch between them. The view
  you pick is saved with the embed, so everyone opening the page sees the same one.
- Comments on notes: select text and choose Comment, or leave a comment on the whole page.
  Threads take replies, can be resolved and reopened, and update live. @mentions and replies
  notify the people in the thread. People can be invited as Commenters, who read and comment
  but cannot edit. Exports can include comments, and `.nix` archives carry them. The MCP tools `list_comments`, `add_comment`,
  `reply_comment` and `resolve_comment` read and write them.
- Suggesting mode: turn it on to propose edits instead of making them. Typing, deleting,
  formatting and block changes (new paragraphs, lists, indents) show as suggestions that others
  accept or reject one by one, from the Comments pane, or all at once. Published sites and exports
  show the document as it was before the suggestions.
- A word count, reading time and heading outline under every note.

### Changed

- The landing page presents Nix as a free, open-source workspace where people and their AI agents
  work together, with a section on what the companion and your own agents can do, and screenshots
  retaken from the current interface. The gallery adds Homebase, graph, artifact and search shots,
  and the habit tracker now comes from the demo. Every screenshot follows the light or dark theme
  chosen in the page header.
- The `/demo` includes the companion: a sample chat shows it answering from the workspace,
  building a table, making an approved change and remembering a preference. Replies to new
  messages are scripted, since the demo has no model.
- Breaking: Nix is now licensed under AGPL-3.0-only, with additional permissions for plugins,
  content made with Nix and programs that use it through the API, `nixctl` or MCP. Using or
  self-hosting Nix, including commercially, is unaffected; running a modified Nix for other people
  now means offering them its source. Releases up to v0.4.x stay MIT. A commercial licence is also
  offered. See `docs/licensing.md`.
- PDF, DOCX and Markdown exports and DOCX imports go through a presentation tree (`nix-render`)
  that the collaboration server produces from the document. The export worker no longer reads the
  editor's document format, so a new block type cannot silently degrade an export; a tree the worker
  cannot read fails the export instead. Headings below level three now import from DOCX as
  headings. (#273)
- With an Anthropic or OpenRouter key, the companion keeps the last 12 turns of a conversation
  instead of the last 32 messages, so one request that runs many tools no longer makes it forget
  everything before it, and its prompt is cached, so later steps and replies cost less and start
  sooner.
- The companion understands views better: which views apply a saved sort and filters, how smart
  list filters and presets work, and what a view read left out.
- The note tree is now called the Explorer, so "workspace" only means a workspace you belong to.
- **Breaking:** an invitation grants nothing until it is accepted. Invitees no longer get
  provisional access, and signing in no longer accepts a pending invitation. Updating removes the
  provisional access existing pending invitations gave.
- People editing a document appear as small, quiet profiles: their initials in a circle outlined
  in their cursor colour, with their name on hover. A profile disappears as soon as that
  person's tab is hidden or closed.
- Another person's cursor in a note is a thin line in their colour with a small initials circle
  above it, instead of a name block that pushed the text onto the next line.
- The Explorer has a New note button, which makes an untitled note in one press, and a New view
  menu for every other kind of item.
- The companion pet stands on the page without a card behind it.
- Workspace settings take far less room: the name is renamed in place, Leave and Archive sit in
  a menu beside it, the three switches are one Options group, members and pending invitations
  are one People list with a single invite row, and save messages are toasts. New workspace and
  Arrange workspaces moved to the workspace switcher.
- The workspace switcher has a search box: type to filter workspaces by name, Enter opens the
  first match.
- Pets settings are compact: saved pets are avatar tiles, the identity fields share a row, the
  model shows as a status line once connected, instructions fold away, behaviour and device
  settings are one group, and Save appears only when something changed.
- The optional landing page follows the new design: a hero gallery with a screenshot of every view
  (note, board, list, calendar, timeline, spreadsheet, gallery, checklist, matrix, outline, chart,
  form, habit tracker and companion), a light and dark theme switch, and sections on views, the
  companion and owning your data.
- The optional `/demo` now runs the full Nix interface over a sample workspace held in the
  browser: the sidebar, notes, every view, structured items, My Day and the calendar. Nothing is
  sent to the server and a reload starts over; finances need a real server.

### Removed

- My Day. Homebase is where a day starts now: the My Day page, its rail entry, its Homebase
  tile, `GET /api/v1/workspaces/{workspaceId}/my-day` and `nixctl my-day` are gone. Tasks and
  habits are unchanged and still show in their own views and the calendar.
- The "Show status footer" setting, which no longer controlled anything. Settings > General only
  appears when sites are available, since publishing is all it holds.
- Offline notes. The installed app no longer downloads your notes, the "Keep notes on this
  device" setting, Notes on this device page and Sync notes menu items are gone, and an
  installed app without a connection shows the reconnect screen. Signing out deletes notes an
  earlier version downloaded. Notes created offline that never synced are not published; open
  Notes on this device in the current release and sync before updating to keep them.

### Fixed

- Creating an item with an empty title through MCP `create_item`, or as a blueprint child, keeps
  the title empty instead of refusing it. (#265)

### Security

- **Breaking:** browser upload links now fix the uploaded object's type, so an uploader can no
  longer store a file under a type of their choosing. Tabs and installed apps opened before the
  update, and older `nixctl import`, get "upload failed (403)" until they reload or update. (#211)
- The last-administrator guard counts only administrators who can act: suspended, deprovisioned
  and service accounts, and groups with no active member, no longer let the last real
  administrator be removed, and two administrators revoking each other at once can no longer
  both succeed. (#164)
- The Compose edge now forbids framing the app, as the Kubernetes edge already did. (#212)
- Shipped dependencies with published advisories are updated (Fastify, Axios, Tiptap,
  ProseMirror, the MCP SDK and others), and the Go workers build with Go 1.26.10. (#207)
- CI actions are pinned to commit SHAs and third-party images to digests, with Dependabot keeping
  them current. (#208)


## 0.4.0 - 2026-10-23

### Added

**Note bodies over the API**

- A note body can be read, replaced, or appended as Markdown at
  `GET`, `PUT`, and `POST /api/v1/items/{itemId}/body`. Exchange a personal access token at
  `POST /public/v1/auth/token` and send the returned session as a bearer token. Reading needs
  the read scope and writing needs the write scope. The write is a Yjs update, so an editor
  that already has the note open sees it. Appending adds blocks and leaves the existing rich
  text in place. A canvas or a spreadsheet is refused.

**Site style choices**

- A site can pick its typeface (rounded Nunito Sans, book serif Literata, or Atkinson
  Hyperlegible Next), the mark before headings and cards (square, diamond or none) and its
  spacing (compact, comfortable or airy), in the site settings form or with
  `nixctl site update --typeface --heading-mark --spacing`. Every font is self-hosted.
- Published sites have a Copy button on every code block, and a section's `#` link copies the
  link to that section. On touch screens the section links always show. In search, the arrow
  keys move through the results and Enter opens the first one.
- On phones, docs pages fold "On this page" above the text, and the site navigation sits on one
  scrolling row under the site name. Every page footer has "Back to top".
- List views on published sites show each page's first properties, such as its status, beside
  its title.
- Published charts label every column when there are six or fewer, cut long labels to fit, set
  larger text on phones, and draw a single series in the site's accent.
- A blog home page no longer repeats under "Pages" what the top navigation already links, and no
  longer captions a collection "N pages".

**Landing page and demo**

- An optional landing page for signed-out visitors at `/`, and an optional `/demo` that lets
  anyone try the board, list, calendar, timeline, spreadsheet, gallery, checklist and matrix
  views on sample data kept in the browser, with no account and no server calls. Both are off by
  default; on Kubernetes set `NIX_WEB_LANDING=true` and `NIX_WEB_DEMO=true` before
  `deploy/k8s/deploy.sh`.

### Changed

- Links on published sites take the site's accent colour, adjusted until it reads at 4.5:1 on
  both themes. Dates, tags and other metadata use the site's own typeface when it is the serif
  or Atkinson.
- A Kubernetes install can turn remote MCP off with `NIX_MCP_ENABLED=false` on
  `deploy/k8s/deploy.sh`. The `/mcp` route and its service are removed, and Settings no longer
  shows an MCP endpoint. It stays on by default.
- The backend runs on the .NET 10.0.13 servicing release (ASP.NET Core, Entity Framework Core and
  JWT bearer authentication), and the Go workers take minor updates to their PDF, image and
  RabbitMQ libraries.

### Fixed

- A Compose release now pulls and restarts the remote MCP service when the `mcp` profile is on.
  Before, turning the profile on never started it.
- The one-line install lists Docker with the Compose plugin, `curl`, `openssl`, `jq` and about
  8 GB of memory for Docker before the command. `deploy/install.sh` stops if one of those tools
  is missing, and warns when Docker has less than about 8 GB.

## 0.3.1 - 2026-10-21

### Added

**One-line install**

- `deploy/install.sh` installs or upgrades Nix on one machine from a single command: it generates
  every secret, bundles the identity provider behind Caddy with automatic HTTPS, migrates the
  database and prints the administrator sign-in. Re-running upgrades. With no argument it is
  a try-out at `http://nix.localhost` needing only Docker; `--kubernetes` installs into the
  current `kubectl` context.
- Pushing a `vX.Y.Z` tag names that commit's images `vX.Y.Z` and `latest`, which the installer
  uses by default.

**Interactive replies and artifacts (OpenUI, ADR-0066)**

- The pet and chat notes can answer with live components: calculators, quizzes, converters,
  forms, tables, charts and lists of your items, built from generic pieces (state, inputs,
  buttons, expressions, date functions and validated forms). Lists of your items stay live and
  respect permissions and locks.
- Save any component as an artifact: a new item kind that opens in a pane, embeds in notes and
  keeps its values for everyone who opens it. Edit its source like a note, or ask the pet to
  change it, with a before and after preview.
- Components can change your workspace (add entries, tick off tasks, write notes) through an
  approval card. "Apply without asking" in the pet panel covers them under the usual rules.
- Approval cards show a summary of what changes, and simple requests (titles, note text,
  property values, task completion) can be edited before you approve; the pet is told what you
  changed.
- Ask the pet to adjust a component it just made, and it changes only what you asked.
- The pet can add a custom view to a collection and change its program; the approval card shows
  the whole program before and after.
- Published sites show a notice in place of an interactive component.

**Pet attachments**

- The pet reads files you attach or link in a note: text, Markdown, CSV and JSON as text, PDFs
  by their text (a scanned PDF by a picture of its first page), and images as pictures it can see.

**Vim mode**

- Text objects (`iw`, `aw`, quotes, brackets, `ip`, `ap`) with `d`, `c`, `y` and in Visual mode.
- `.` repeats the last change, including the text typed in its Insert.
- `f`, `t`, `F`, `T` with `;` and `,`; `{` and `}`; `r`, `~`, `J`, `s`, `S`, `Y`, and `>>`/`<<`
  to indent list items.
- Search with `/` and `?`, then `n` and `N`, typed in the status line.
- Marks (`m`, `` ` ``, `'`), named registers and the `"+` clipboard register, macros (`q`, `@`),
  and `:` commands for line numbers and `:s` substitution.

**Emacs mode**

- Incremental search with Ctrl+S and Ctrl+R, query replace with Alt+%, and goto-line with Alt+G G,
  typed in a status line under the note.
- Numeric arguments (Ctrl+U, Alt+digits) and Ctrl+X Z to repeat the last command.
- Word case (Alt+U/L/C, Ctrl+X Ctrl+U/L), transposing (Ctrl+T, Alt+T), Alt+Backspace, Alt+Z,
  Alt+\ and Alt+Space, Ctrl+O, Alt+^, Alt+M, and paragraph motion with Alt+{ and Alt+}.
- A mark ring (Ctrl+U Ctrl+Space), Ctrl+X Ctrl+X and Ctrl+X H; registers for text and places
  (Ctrl+X R S/I/Space/J); and keyboard macros (Ctrl+X ( ) E, F3 and F4).
- Vim's `{` now stops on an empty block straight before the cursor.

### Fixed

**Multi-line values in views**

- Copying spreadsheet or sheet cells that hold line breaks, tabs or quotes no longer spills into the
  rows below on paste: such values are quoted, as Excel and Google Sheets do.
- A one-line text property that holds line breaks (from the API, an import or the pet) is edited
  as several lines, so the first edit no longer joins them.
- Spreadsheet cells edit long text in a box that grows, with Alt+Enter or Shift+Enter for a new
  line, and show the first line with "…" and the whole text on hover.
- Long text in a list or calendar cell rests as one clean line; matrix, checklist and query rows
  keep line breaks and stop at two or three lines.
- Board and gallery cards no longer read each value twice to a screen reader.

## 0.3.0 - 2026-10-16

Work recorded on 2026-10-15 and 2026-10-16. The `v0.3` branch is merged into `main`.

### Added

**Note/view conversion and document exports**

- The workspace pet offers "Turn this note into sensible Nix views" and "Write a note from
  these views". Conversion preserves the original note, entries and views, uses the existing
  approval previews, and reports sampling or access limits.
- PDF, Word and Markdown exports include readable static representations of every view kind,
  with accessible source records, field definitions and form content. Incomplete source
  snapshots are labelled. Interactive queries, calculations and controls are not reproduced.
- Spreadsheet exports retain cell contents and formulas as text. Canvas exports include a
  labelled inventory of text, geometry and connections. Attachments link to their original
  Nix items. Unfamiliar body kinds retain readable stored fields.
- Markdown keeps readable children of unfamiliar editor blocks, with a presentation warning
  and a bounded nesting limit. Exported source content escapes active HTML, and document
  exports preserve the exact decimal text of numeric properties.
- Provider tool calls can supply object arguments as native JSON or JSON-encoded text; both
  encodings pass through the same operation, size, depth and permission checks.

**Dynamic fields**

- Fields can suggest values from previous entries in the same field, supporting growing lists
  such as "Who offended you" in a grudge list.
- Select and multi-select choices can come from other notes and fields. Field-source settings
  are supported by the editor, templates, API and companion tools.
- The AI companion can change a field's property type.

**Workspace groups**

- A groups hub at `/workspaces/groups` and a page for each group at
  `/workspaces/groups/:groupId`, with Overview, Chats and Manage tabs.
- Create, rename, order and remove personal groups, and assign accessible workspaces. Groups
  organise navigation and analysis without granting access to their contents.
- Group pages show their workspaces and saved chats, with prompts such as "Compare priorities"
  and "Summarize recent work". Analysis starts when requested; there is no automatic briefing.
- New-chat setup shows the pet, selected source workspaces and destination workspace or parent
  note. The last destination is remembered per group and checked before reuse.
- Groups retain references to saved chat notes, filtering references the reader cannot access.
  Removing a group leaves its chats and workspaces intact.

**Chat notes and cross-workspace analysis**

- New > Chat and a Chat view for live conversations. A conversation is an ordinary parent note
  with ordered message children; its document body and other views remain usable.
- Saved messages, source links, paginated history, streaming replies, errors, cancellation and
  a composer use the pet conversation interface. Existing content needs compatible message
  fields before a Chat view can be added.
- Core stores conversation configuration, messages and turn state. Completed messages survive
  refreshes and service restarts; provider sessions are private and replaceable.
- One active turn per conversation, interrupted-turn status and stable request identifiers
  prevent concurrent replies and duplicate messages on retry.
- Readers can read saved transcripts. Editors send using their own connected provider account;
  provider credentials and provider thread identifiers remain private.
- Conversations keep an explicit source-workspace selection. Later group membership changes
  do not expand it; changing sources is recorded and affects future turns.
- Source access is checked by Core on every turn and tool request. Analysis tools are
  read-only. An unavailable source pauses sending until an editor removes or replaces it.
- Retrieved evidence carries workspace and item attribution. Replies report unavailable or
  incomplete sources, and existing locked-content restrictions remain enforced.
- Save as chat note previews the retained private transcript, destination, source scope and
  sharing implications, then copies it into a live note. The original private history remains;
  trimmed messages and hidden provider context are not imported.
- Save insight as note previews editable assistant content and a destination before creating
  an ordinary note. Saving cross-workspace content to a shared destination requires explicit
  sharing confirmation.
- Long replies are stored in bounded message children and displayed as one logical message.

**APIs, archives and tooling**

- Conversation APIs and `nixctl`/MCP commands support creation, transcript import, inspection,
  paginated history, source changes, sending, watching and cancellation.
- The `chat` view kind is supported by Core validation, generated OpenAPI/client contracts,
  structure tools, view creation, rendering and archives.
- Native archive export/import preserves chat content and portable configuration, excluding
  active turns and private provider runtime state. Static HTML and SVG exports show transcripts
  without a composer.
- Proposed ADR-0062 records Core-owned chat history and the boundary between durable messages
  and private provider sessions. Existing architecture decision statuses are preserved.

**Sites**

- Attached MP4 and WebM videos play in a `<video controls>` player where a file block stands, with
  the download link and size beneath it. Videos are at most 50 MB, are checked by their file
  signature, and are published as stored, so metadata such as location is not stripped. The file
  server answers single-range requests so players can seek, and the site policy allows media from
  its own origin. Migration `SiteVideoFiles` widens the build-file size check.
- Approving first publishes is available in Settings (a **Site approvals** tab for approvers) with
  confirmation dialogs and an optional rejection note, as well as through `nixctl`.
- An **Administrators** tab manages tenant administrators (`GET /api/v1/tenant/roles`,
  `PUT`/`DELETE /api/v1/tenant/admins/{principalId}`; the last administrator cannot be removed)
  and site approvers (`GET`/`PUT`/`DELETE /api/v1/sites/operators`). Approvers named in
  `Nix:Sites:Operators` stay read-only; granted approvers live in the new `site_operator` table
  and cannot read instance-wide backup status. `GET /api/v1/me` gains `features.siteApprover`.
  Write routes need an admin-scope token. Grants and revocations are audited.
- A publish reports dated posts it withheld as scheduled, undated or invalid-dated.

**My Day, canvas CLI and habits**

- `GET /api/v1/workspaces/{id}/my-day`, `nixctl my-day` and a My Day workspace page show the
  caller's due, overdue and assigned tasks and the habits scheduled today, with explicit coverage
  when a limit or an unreadable item narrows the answer.
- `nixctl canvas` commands read and write canvases with guarded payload checks.
- Outline, timeline and calendar views use the shared item selection, and habit trackers gain the
  shared item actions.

### Changed

- Workspace-menu groups are collapsible, and the desktop search bar is wider.
- Graph labels appear on hover.
- Older workspace-scoped group URLs redirect to the canonical group page.
- Drive uses shared selection checkboxes, keyboard and range selection, selected-item dragging,
  and the floating bulk-action tray. Download remains available alongside shared Move and
  Delete actions. Alt-click opens the selected item beside the current view.
- Mermaid loads when a diagram first renders, reducing the production app entry bundle from
  1,044,315 to 875,536 gzip bytes in the measured build comparison.

### Fixed

- Sites no longer serve a stored file the live build does not list: assets live in one per-site
  store, so a file removed from the site stayed public until its old build was purged. Downloads
  and images now answer 404 once a publish drops them. Images already cached by a browser or CDN
  (a one-year lifetime) are not recalled; see issue 166.
- The worker encodes file item ids in its Core request path.
- Site builds containing a video no longer fail at upload (the storage key builder rejected MP4
  and WebM).
- Views keep focus and native selection gestures, reveal selection controls on hover, and keep
  habit selection beside titles. Deleting a selection that extends beyond the loaded sidebar page
  works.
- CI: the changed-path test used a file path in the wrong case (hidden on macOS), the video
  styles used a raw colour the design-token guard rejects, and the video range code had lint
  errors.
- [#46](https://github.com/sianachi/Nix/issues/46): changed-path validation checks formatting of
  changed TypeScript files, including paths with spaces, and skips deleted files.
- [#50](https://github.com/sianachi/Nix/issues/50): cancelling a broker publish clears its
  publisher and pending confirmations so the next publish cannot consume a stale acknowledgement.
- [#92](https://github.com/sianachi/Nix/issues/92): archive ZIP timestamps are reproducible across
  time zones, including daylight-saving gaps. Template catalog archives were regenerated with
  unchanged uncompressed content.
- [#51](https://github.com/sianachi/Nix/issues/51): ordinary code blocks no longer load Mermaid;
  diagram rendering retains its serial queue, security settings and theme handling.
- [#156](https://github.com/sianachi/Nix/issues/156): Drive selection and bulk actions follow the
  shared view behaviour, including visible checkboxes on hover or keyboard focus.

### Security

- The video, site-serving and approver/administrator changes were reviewed. No exploitable issue
  was found. Design follow-ups are tracked as issues 162 to 167: approvers can grant approver
  rights, grants made before operators are configured persist, the last-administrator guard counts
  administrators who cannot act and is not race-proof, withdrawn images can remain in caches, and
  two migrations were hand-written without a snapshot check.

### Validation and current limits

- Feature validation included backend unit tests, real PostgreSQL permission and integration
  tests, CLI and collaboration tests, package checks, and browser accessibility stories.
- Live local checks exercised cross-workspace analysis with citations, reopening saved chats,
  restart persistence, retry deduplication, cancellation, frozen source scope, insight saving
  and native archive round trips through supported tooling.
- The final issue-batch checks passed 4,106 frontend tests, 21 Chromium/accessibility stories,
  127 export tests, three template-catalog tests, Go checks and the production frontend build.
  Archive generation also produced identical bytes on macOS and ARM64 Linux.
- Existing private pet conversations remain compatible and are copied only on request.
- Worker interruption or trashing an ancestor can take up to the four-minute turn lease to
  mark a reply interrupted. Conversation watch currently polls fresh snapshots.
- SVG exports show up to 60 logical messages with a truncation indicator; HTML exports retain
  the full eligible transcript. Provider context uses a bounded recent history while saved
  conversation history remains durable.
- The video, approver and administrator work was verified with targeted backend unit and
  integration tests, API client tests, targeted web tests and lint, typecheck and design guards.
  The full web and backend suites ran only in CI, and the new settings tabs were not checked in a
  browser. The person picker offers only people in the current workspace, and the approvals table
  shows a shortened requester id.
- Two optional Versity object-storage integration tests were skipped. Broker cancellation was
  tested through the publisher interface, without a live RabbitMQ cancellation probe. The
  Mermaid measurement compares build sizes, not browser loading speed.

### Commits

- `51015f77`: dynamic field sources, workspace groups and durable chat notes.
- `d3a30248`: TypeScript formatting validation (#46).
- `26bb09f8`: broker confirmation cleanup after cancellation (#50).
- `b57faf8e`: reproducible archive timestamps and catalog generation (#92).
- `b80177aa`: lazy Mermaid loading (#51).
- `d7dc47d8`: shared Drive selection and bulk actions (#156).
- `5b1ca0c1`, `22aba668`: video player for attachments and its storage-key fix.
- `269f8e48`: serve only the assets the live build lists.
- `65578700`, `5c1fe65c`: approver and administrator management, API and Settings.
- `e9e1540f`, `8d7349e6`: My Day read and `nixctl canvas`.
- `895437f2`, `eb4ab14d`, `80ec8a27`: faster backend and frontend CI and the fixes it surfaced.

## 0.2.0 - 2026-10-15

### Added

**Views and items**

- New menu: every structured item type under headings, including a Chart recipe.
- Views: resizable columns in list and spreadsheet views, remembered per device.
- Views: a per-view "Open items" setting (Auto, Full page, Dialog, Beside, New tab, None) with a
  context-aware Auto policy. Graph nodes get their own open control (no Beside).
- Views: multi-select with Shift and checkboxes, one selection gesture model, a floating
  selection tray, bulk move and bulk delete with per-item refusals. Board cards and checklist
  lines draw the same checkbox as lists and galleries.
- Views: Rename, Move to and Delete are offered from every view that supports them; a caption
  says what a drop changes; list rows can be dragged onto each other to reparent them.
- Settings: tabs regrouped, with device-only settings marked; settings components reorganised
  into subfolders.
- Settings: interface settings sync across devices through a per-user store
  (`/api/v1/me` settings endpoints); retired keys stay repairable.
- Settings: "Keep notes on this device" toggle (off hides the sync footer) and a Publishing
  toggle for sites.
- Settings: operators see nightly backup status; the Compose and k3s backup jobs record each
  run in a capability-only table.
- Workspaces: personal groups and pins in the workspace menu, managed under Settings >
  Workspace, with clearer group and pin controls.

**Editor**

- Markdown editing mode over the collaborative note, with a losses dialog, a remote-change
  warning and one-step undo.
- `[[` note-link picker in Markdown mode, sharing the item search.

**Pets and chat**

- Providers: Claude (Anthropic) and OpenRouter, with per-person API keys; models that cannot use
  tools are labelled. A per-pet "Apply changes without asking by default" setting, also offered
  in note chats.
- Named, resumable chat threads: rename, search and continue past conversations; the companion
  conversation opens as a pane tab.
- Chat reads the open note (attached by id when unlocked), searches before answering and cites
  its sources. Several notes can be attached to one message.
- Regenerate the last reply and edit the last message, replacing only that turn.
- Code in replies is highlighted (accessible colours, lazy-loaded) with a copy button; a slash
  menu offers the suggestion actions; the pet shows its thinking pose while it works.
- `nixctl pet` gains rename and resume-history operations; `nixctl chat eval` adds context
  cases and citation scoring for the 6.8 baseline.

**MCP**

- Remote Streamable HTTP endpoint (`nixctl mcp --listen`), note and item tools, and a
  Settings > MCP tab for tokens and setup. Setup is documented for Claude Code, Codex and other
  clients.

**CLI and tooling**

- `nixctl stress run --scenario collab-edit`; a stress peer stops at its first failed edit and
  the run stays local.
- ADR-0063 (Nix Sites) and ADR-0064 (git sync, deferred) are tracked in `docs/adr/`.

### Changed

- Sites require `Nix:Sites:Enabled` in addition to a domain and are off everywhere but the
  designated production deployment; every sites route is refused while off.
- `GET /api/v1/me` carries deployment features (sites, MCP endpoint) as display hints.
- The instance operator check is synchronous.
- The Nix reference archive drops internal handovers, plans and runbooks; docs no longer
  describe speech or OpenSearch as current.

### Fixed

- Locks: items under a closed lock are withheld from trash and plugin metadata reads.
- Collab: recovery from a lost lock session, no refusal resync loop, bounded draft state.
- Sites: the serve process stays up when a stored body fails; redirect paths are encoded;
  preview cards drop XML-forbidden characters.
- Pets: provider failures are classified and truncated replies no longer pass as answers; setup
  and runtime follow the selected provider; threads stay valid; long item titles are clipped.
- Calendar workers: all-day switches sync to Google and duplicate pushes stop.
- Settings: one account's settings no longer leak into another's on a shared browser;
  suggestion settings are split from UI settings.
- Graph: labels keep a readable size at every zoom, name the focused node first, try the other
  side of a node before dropping a colliding label, and no longer skip labels that have room.
- Views: container views are told when an item moves; a view's open mode is validated like the
  backend; announcements for automatic column widths.
- Editor: the Markdown link picker sits in flow.
- Chat: the composer stays a plain textbox; the note list persists; copy failures are reported.
- Backup: a missing local status counts as failed; nightly recording is hardened; "off-site"
  shows as never when it has not run, per-step runs are counted and overdue refreshes on a timer.
- Release CI repaired and remote transports secured.

### Security

- Workspace arrangement, provider keys and MCP token management are interactive-only for
  personal access tokens; provider keys are stored protected and never returned.
- PR #160 (chat threads) was merged without a security review; one is owed before release.
