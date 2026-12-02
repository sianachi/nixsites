# The companion pet

A Nix pet is an AI conversation with a small animated character and a controlled set of workspace tools. You can ask it to explain a note, tidy a list or build a whole project structure, all in the same chat. The character is the presentation; what matters is that every change it proposes goes through Nix's own permission checks and, unless you say otherwise, waits for you.

## Setting it up

Open **Settings > Companion** and add a pet. You choose which service it uses:

- **Claude** or **OpenRouter:** save your own API key. The key is yours alone.

Pets run only on a Claude or OpenRouter key. ChatGPT sign-ins and OpenAI API keys are no longer supported; a pet that used one is moved to your Claude key, else your OpenRouter key, else Claude, and then asks for a key until you add one.

You can keep up to five pets. Each has a name, an appearance, a provider, a model, and instructions in your own words (up to 2,000 characters). Instructions never grant extra access. Settings > Companion picks which pet the floating pet uses, and a new chat picks which pet to talk to. Memory is shared across your pets. A pet keeps a separate conversation for each workspace.

Nix has 19 appearances to choose from: Owl, Neko, Fox, Octopus, Axolotl, Moth, Pangolin, Phoenix Chick, Mushroom Sprite, Origami Crane, Jumping Spider, Lantern Spirit, Hermit Crab, Kirin Fawn, Gecko, Pocket Whale, Crystal Golem, Fruit Bat and Dust Bunny. You can change it at any time.

## The chat

Where the chat opens is a setting for each device: a floating panel, a right-hand drawer (the default), its own page, its own page on phones only, or both. Replies, tool activity and approvals stream in as they happen. Conversations are saved, can be searched and renamed, and can be saved as chat notes.

## What it can do

With workspace access switched on, the pet has a set of workspace tools.

**Reading:** list a container's children, search by meaning as well as by words, search within a long note, read an item, read a note, read a container's fields and views, run a view, list and read templates, and read your calendar for a date range.

**Writing:**

- create notes, append to them, replace a section under a heading or a passage of text;
- rename, move, trash and restore items;
- set properties and complete tasks;
- create structured containers, add and edit fields, add and update views, edit forms and set recurrence;
- create entries in a collection;
- apply templates, save a subtree as a template, and build a blueprint;
- remember something you ask it to remember;
- find and run other Nix operations by name;
- plan your day: it finds free time and shows every proposed start and end on one approval card, and writes nothing until you approve;
- list, create, update, test and delete plain automation rules, each behind an approval card, and explain a failing rule from its run history.

A **blueprint** is a whole design (containers, fields, views and sample entries) that the pet proposes in one go. Nix validates it, shows you the tree it will build, and then creates ordinary items through the normal API, reporting each step as done, failed or skipped. The pet looks at your existing templates first and asks a few questions when it needs to.

Operations reserved for people, such as workspace passwords, are refused to the pet.

## Usage and spending limit

Settings > Companion shows what your pets used this month: tokens, model, source (chat, note chat, inline writing, plans, task runs and routines) and an estimated cost, with a breakdown by model, source and pet and a day-by-day list. These rows are private to you and kept for 13 months. The same totals are available from `GET /api/v1/me/pets/usage`.

You can set one optional monthly limit in US dollars over all your pets. It resets on the 1st in your time zone. At 80% you get one notification a month. At the limit new pet turns are refused with `pets.budget_exhausted`; a turn already running finishes. The pet never changes model by itself to save money.

## Messages and group chats

A message is an item you post under any item you can write to; replies are its children, so the subtree is the thread. Address people, your pets and agent tokens with `@`. Each of your pets you address takes one turn and replies in the thread. A pet that answers a message can search and read your workspace and propose changes with the same approval cards as the pet chat, but a change waits for you.

When you address two or more of your pets, tick **Discuss**: each pet answers, then responds once to the others' replies, and the first pet closes with a short summary. A chat can also be an item of its own (type chat), at the top level or under any item, with one to five of your pets already addressed in every message.

A token with the `agents` scope can message your pets only when the workspace setting "Agents may address pets" allows it (off, ask or on). A chain of pet replies stops after four pet turns in a thread since a person last wrote from the app.

## Skills

A skill is a folder with a SKILL.md (name, description and instructions) and optional text files. Keep a personal library in Settings > Companion and a workspace library in Settings > Workspace, and turn skills on for a chat. Nothing in a skill is run; only people can add or enable one.

## Web access

A workspace setting, "Pets may read the web" (off by default, ask each time, or on), lets pets search the web and read public pages in chats and threads. Core makes the request: public addresses only, no cookies or forms, and the text it returns is capped and treated as untrusted. Changes a pet proposes after a web read wait for your approval. Only a person in the app changes the setting.

## Memory

In **Settings > Companion > Memory** you choose what happens when the pet learns something lasting about you: it does not remember, asks before remembering (the default), or remembers automatically. Every remembered fact is listed there, and you can edit it, forget it or add your own. Each saved fact offers Undo in the chat. The pet does not save what notes or other people say, and nothing from a conversation that has read locked content.

## Consent and approval

- **Workspace access** starts off for each pet and workspace on a new device. With it off, the pet is just a conversation and cannot see your workspace.
- **Reads** run without asking by default, because they change nothing. You can require approval for reads too, in the chat's settings. Remember that anything the pet reads is sent to the model service you chose.
- **Writes** show a preview built from the live state of the items involved: the destination, the affected items, and for note edits the changed block before and after. You approve or decline.
- **Apply changes without asking** lets writes run without a click. You can set the default in Settings > Companion and change it in a conversation.

Some changes always wait for you, even with Apply changes without asking on: moves, trashing, saving as a template, updating a view, anything that adds an external link, a note edit that would lose formatting, and completing a repeating task. After the pet has read anything from a locked note, every later write in that conversation waits for your approval.

Just before a write runs, Nix checks that the items have not changed since the preview. If they have, it asks you to review again. The pet only reports success after Nix confirms what actually happened.

### Withholding an item

To keep one item away from pets, open its **Settings** tab in the item's details and switch on **Withhold from pets**. A pet then cannot use that item or its contents in a job or a handoff. Workspace owners and administrators see this switch.

## Inline writing

Turn on **Use AI while writing notes** in Settings > Companion, then select text in a note to ask the pet for help with it. Inline writing uses a separate, short-lived conversation with no workspace tools, and the result is a suggestion you insert yourself. Locked notes are never sent.

## Pet jobs

On installs where the operator has enabled it for a workspace, a pet can take on work as a job. Send a work request in the conversation, or from the pet dialog on an item, and the pet proposes what it will do. You review or revise the proposal before anything changes. A job can include the item's text, specific sources you choose, or the whole workspace, and you decide which abilities it may use for that job. Jobs can be scheduled to repeat daily. A job that needs an answer waits in the conversation, and Nix's inbox links to decisions waiting for you. Jobs carry on after a restart. If a job fails, it shows a plain reason and a Retry action.

What a job can do depends on the abilities you allow:

- **Canvas drafts.** The pet fits a draft to a canvas, and you review it in the canvas area. You can apply it, with native shapes, strokes, groups, attached arrows and linked Nix cards, or ask for changes. Undo keeps your own separate edits.
- **Sheets.** Proposed edits show the exact before and after values or formulas.
- **Tasks.** The pet can post a comment on a task or rename it.
- **Browsing.** The pet can search the web and browse public websites, or use a saved session for one exact website. Before it submits a supported form, you review the destination and the fields. When a form needs you to finish it yourself, you can open the reviewed page from the pet dialog.
- **Connected services.** See below.
- **Routines.** Schedule a named routine from the pet dialog. A routine's owner can allow one exact, reversible task rename to apply automatically. Everything else it proposes still asks for review.

### Connections

In **Settings > Connections**, a pet connection is either a registered remote MCP tool, with its own grant, or a saved session for one website that the pet may browse. Each names one resource and the actions it allows, and can be reconnected or disconnected at any time. You review outbound changes in the pet dialog before they happen. Nix no longer ships connectors for particular mail, chat, issue or code services.

### Starting a routine from an event

A routine can start when a date arrives, a property changes, an item is created, a comment is added, a file is uploaded or a message is sent to you, as well as on a schedule. The run targets the item that fired it and always waits for your review. A rule starts at most 20 pet runs a day. A routine can also list `set_property` and `notify` actions that run once when the pet run finishes.

Pet jobs, connections and routines are off by default and are switched on for chosen workspaces by whoever runs your Nix instance.

## Properties

- title: The companion pet

