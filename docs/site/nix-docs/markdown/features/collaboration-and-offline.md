# Collaboration and offline

## Live collaboration

Notes, canvases and sheets are edited live. Several people can work in the same document at once, see each other's cursors and presence, and never overwrite each other's changes. Edits are merged with a CRDT and saved to an append-only log. A connection indicator shows whether your changes have reached the server.

Every edit is checked against your role when it arrives, and a session is re-authorised while it stays open, so removing someone from a workspace takes effect in documents they already have open.

## Roles

Each member of a workspace has one role: owner, editor, commenter or viewer. A commenter can read and comment on notes but cannot change them. A viewer can only read.

## Comments and suggesting

Comments are threaded. Select text in a note to comment on it, or start a thread on the note as a whole. You can reply, mention people, edit your comment, and resolve or reopen a thread. The **Comments** tab in the item's details lists the threads.

Suggesting mode records edits as suggestions that someone with edit rights can accept or reject, one at a time or all at once. Both are off until someone switches them on for a note, in the note's **Settings** tab (see [Items and views](nix://item/01a130b0-0d81-79b5-8927-e37cdc15a7d3)).

## Private chats

Use the **Chats** button in the header or press Ctrl+Alt+M (Command+Option+M on Mac) to start a conversation with a workspace member or create a group. Group members can mute a conversation or leave it. The owner can change membership, transfer ownership, or close a group when they are the last person in it. Removing someone also removes their access to the group history. Sending an item link never changes who can open the item.

For a message you want to return to, choose a bookmark or personal reminder. Find both in **Bookmarks**. You can also create a note or task after reviewing its contents and destination.

Signing out or switching accounts clears unsent drafts on a shared browser. Send or save important text first.

## Discussions and reviews

Assign a discussion, set a due date or create a linked task. Open the collaboration inbox from **Notifications** to reply, snooze or mark work done. **Catch up** shows changes since your last visit. You can share a presence status and follow a teammate's viewport in a note, sheet or canvas.

In **Review & share**, request review of a saved version, compare revisions and record a decision. When a site includes a page under review, all requested reviewers must approve the current version before it can be published. A workspace owner can withdraw the requirement.

## Version history

Every document has a history built from its edit log.

- Browse revisions. A revision is a run of edits by one person without a long pause.
- See the document as it stood at any revision.
- Restore an earlier state. A restore is added as a new revision, so nothing is lost.
- Name a revision. Named versions are kept permanently, whatever the history retention.

## Phones, tablets and the desktop

On phones, Nix takes a compact shape: a floating top row with the Explorer, details and your profile, and a floating bottom bar for back, forward, find, new note and open tabs. Calendar, Inbox, your pet and Settings are in the bottom bar's menu. On a tablet the layout follows the window's shape: held upright it uses the phone layout, and held sideways it uses the desktop layout with touch-sized controls.

## The installed app

Install Nix from your browser to get an app with its own window, launch shortcuts for New note, Today and Search, a share target and a Markdown file handler. It remembers where you were and offers right-click menus and keyboard shortcuts like a desktop application. This is the only Nix app: the separate iOS, Android and desktop apps were removed in 0.9. It needs a connection to open.

## When the connection drops

- You can go on writing in a note you have open. The browser keeps the changes and sends them when it reconnects, and edits from other people merge with yours.
- Everything else, such as creating or moving items, needs a connection. Opening Nix without one shows a reconnect screen, and Nix tries again by itself.
- A drop shorter than three seconds is not shown as offline.
- Signing out clears what the browser kept, and warns you first when changes have not reached the server.
- Password-locked notes are never kept on the device.

