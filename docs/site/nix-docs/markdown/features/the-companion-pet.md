# The companion pet

A Nix companion can explain a note, tidy a list or build a project structure with you. It works within your permissions. You can review proposed changes before they are applied.

## Setting it up

Open **Settings > AI > Chat** to choose Claude, OpenRouter or OpenAI and save your own API key. OpenAI chat works even when calls are off. A ChatGPT subscription does not include API usage. You can also set up AI during your first visit. Access tokens can read companion settings with the read scope. To change them, use Settings.

You can keep up to five companions. Each has a name, an appearance, a provider, a model, and instructions in your own words (up to 2,000 characters). Instructions never grant extra access. In Settings > AI you can choose the floating companion. When you start a chat you choose who to talk to. Memory is shared across your companions. A companion keeps a separate conversation for each workspace.

Choose an animal, a human or a blob companion. Preview the character before saving. You can change its appearance at any time.

## The chat

Chat in the side panel or open the full page. Select **Using** to see what the companion can access. Open the **\+** menu for the chat model and job options. Completed lookups collapse into a single line. You can undo a property change from the chat while it stays open.

## Calls

Calls start disabled. If the operator enables them, use **Settings > AI > Calls** to adjust the time limit and spoken approvals. Your personal OpenAI key can cover chat and calls. An operator can also allow a shared key for calls with usage limits.

You decide whether to share your camera or screen. Voice and the selected visual source go to OpenAI. A companion needs workspace access to work with your items. When you ask about a note, it starts read-only. Choose **Approved edits** to let the companion propose changes. Check the destination and preview before you approve. If you enable spoken approvals, answer with the code for the current request.

## What it can do

With workspace access switched on, the companion has a set of workspace tools.

**Reading:** list a container's children, search by meaning as well as by words, search within a long note, read an item, read a note, read a container's fields and views, run a view, list and read templates, and read your calendar for a date range.

**Writing:**

- create notes, append to them, replace a section under a heading or a passage of text;
- rename, move, trash and restore items;
- set properties and complete tasks;
- create structured containers, add and edit fields, add views and change one setting of a view at a time, edit forms and set recurrence;
- create entries in a collection;
- apply templates, save a subtree as a template, and build a blueprint;
- remember something you ask it to remember;
- find and run other Nix operations by name;
- plan your day: it finds free time and shows every proposed start and end on one approval card, and writes nothing until you approve;
- list, create, update, test and delete plain automation rules, each behind an approval card, and explain a failing rule from its run history.

A **blueprint** is a whole design (containers, fields, views and sample entries) that the companion proposes in one go. Nix validates the blueprint, shows you the tree it will build and reports each step as done, failed or skipped. The companion looks at your existing templates first and asks a few questions when it needs to.

Operations reserved for people, such as workspace passwords, are refused to the companion.

## Usage and spending limit

Settings > AI shows what your companions used this month: tokens, model, source (chat, note chat, inline writing, plans, task runs and routines) and an estimated cost, with a breakdown by model, source and companion and a day-by-day list. These rows are private to you and kept for 13 months. The same totals are available from `GET /api/v1/me/pets/usage`.

You can set one optional monthly limit in US dollars over all your companions. It resets on the 1st in your time zone. At 80% you get one notification a month. At the limit new companion turns are refused with `pets.budget_exhausted`; a turn already running finishes. The companion never changes model by itself to save money.

## Messages and group chats

A message is an item you post under any item you can write to; replies are its children, so the subtree is the thread. Address people, your companions and agent tokens with `@`. Each of your companions you address takes one turn and replies in the thread. A companion that answers a message can search and read your workspace and propose changes with the same approval cards as the companion chat, but a change waits for you.

A private group can include workspace members, companions or both. Only current members with workspace access can read the group and its history. Sending an item link leaves the original permissions unchanged.

When you address two or more of your companions, tick **Discuss**: each companion answers, then responds once to the others' replies, and the first companion closes with a short summary. You can also start a group with people when AI is off.

A token with the `agents` scope can message your companions only when the workspace setting "Agents may address companions" allows it (off, ask or on). A chain of companion replies stops after four companion turns in a thread since a person last wrote from the app.

## Skills

A skill is a folder with a SKILL.md (name, description and instructions) and optional text files. Keep a personal library in Settings > AI and a workspace library in Settings > Workspace, and turn skills on for a chat. Nothing in a skill is run; only people can add or enable one.

## Web access

A workspace setting, "Companions may read the web" (off by default, ask each time, or on), lets companions search the web and read public pages in chats and threads. Core requests public addresses without cookies or forms. It limits the text returned and treats it as untrusted. Changes a companion proposes after a web read wait for your approval. Only a person in the app changes the setting. A link another member or companion posted in a thread requires your approval before the companion follows it. Withholding a message also hides its replies from companions.

## Memory

In **Settings > AI > Memory** you choose what happens when the companion learns something lasting about you: it does not remember, asks before remembering (the default), or remembers automatically. Every remembered fact is listed there, and you can edit it, forget it or add your own. Each saved fact offers Undo in the chat. The companion does not save what notes or other people say, and nothing from a conversation that has read locked content.

## Consent and approval

- **Workspace access** starts off for each companion and workspace on a new device. With it off, the companion is just a conversation and cannot see your workspace.
- **Reads** run without asking by default, because they change nothing. You can require approval for reads too, in the chat's settings. Remember that anything the companion reads is sent to the model service you chose.
- **Writes** show a preview built from the live state of the items involved: the destination, the affected items, and for note edits the changed block before and after. You approve or decline.
- **Apply changes without asking** lets writes run without a click. You can set the default in Settings > AI and change it in a conversation.

Some changes always wait for you, even with Apply changes without asking on: moves, trashing, saving as a template, updating a view, anything that adds an external link, a note edit that would lose formatting, and completing a repeating task. After the companion has read anything from a locked note, every later write in that conversation waits for your approval.

Just before a write runs, Nix checks that the items have not changed since the preview. If they have, it asks you to review again. The companion only reports success after Nix confirms what actually happened.

### Withholding an item

To keep one item away from companions, open its **Settings** tab in the item's details and switch on **Withhold from companions**. A companion then cannot use that item or its contents in a job or a handoff. Workspace owners and administrators see this switch.

## Inline writing

Turn on **Use AI while writing notes** in Settings > AI, then select text in a note to ask the companion for help with it. Inline writing uses a separate, short-lived conversation with no workspace tools, and the result is a suggestion you insert yourself. Locked notes are never sent.

## Companion jobs

On installs where the operator has enabled it for a workspace, a companion can take on work as a job. Send a work request in the conversation, or from the companion dialog on an item, and the companion proposes what it will do. You review or revise the proposal before anything changes. A job can include the item's text, specific sources you choose, or the whole workspace, and you decide which abilities it may use for that job. A job that needs an answer waits in the conversation, and Nix's inbox links to decisions waiting for you. Jobs carry on after a restart. If a job fails, it shows a plain reason and a Retry action.

What a job can do depends on the abilities you allow:

- **Canvas drafts.** The companion fits a draft to a canvas, and you review it in the canvas area. You can apply it, with native shapes, strokes, groups, attached arrows and linked Nix cards, or ask for changes. Undo keeps your own separate edits.
- **Sheets.** Proposed edits show the exact before and after values or formulas.
- **Tasks.** The companion can post a comment on a task or rename it.
- **Routines.** Background routines created or edited by a companion or MCP are saved as disabled drafts. Review the instructions, access and schedule, then enable the routine through the API or `nixctl`. Existing rules continue to run.

### Outside services

Companions cannot browse websites with your sign-in. They can search the web and read public pages when the workspace allows it (see Web access above).

### Starting a routine from an event

A routine can start when a date arrives, a property changes, an item is created, a comment is added, a file is uploaded or a message is sent to you, as well as on a schedule. The run targets the item that fired it and always waits for your review. A rule starts at most 20 companion runs a day. A routine can also list `set_property` and `notify` actions that run once when the companion run finishes.

Companion jobs and routines are off by default and are switched on for chosen workspaces by whoever runs your Nix instance.

