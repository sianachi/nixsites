# January 2027

## 1.0.0-rc.3

### Private conversations and follow-ups

Open **Chats** from the header or press Ctrl+Alt+M (Command+Option+M on Mac). Start a private conversation, add people or companions to a group, or send a link from an item menu. Sending a link leaves the item's permissions unchanged. Only current group members with workspace access can see the group's history.

Turn a message into a note or task, bookmark it, or set a personal reminder. When you create a task or note, check the text and destination before saving. Anyone following a link back to the conversation still needs access.

### Companions and collaboration

Choose OpenAI, Claude or OpenRouter for text chat in **Settings > AI**. Calls are off by default. When an operator enables them, you can speak with a companion, choose whether to share a camera or screen and review workspace actions. Each action still uses your permissions.

Review site changes before publication, set expiry times on public links and use the Site panel to check what readers can see. Archived workspaces stop serving public forms.

### Before upgrading

- Back up PostgreSQL and verify the backup. Apply all nine migrations through `20270101100000_PersonalTableIsolation`. Upgrade Core and the Node services together before using expiring links or review checks.
- Rolling back after a private group ownership transfer or closure requires restoring the pre-upgrade backup. This discards changes made after that backup.
- After a local password reset, reconnect push notifications, calendar feeds and companion peers. Signing out clears unsent browser drafts.
- Update MCP clients for the new confirmation requirements and view arguments. Manage companion settings in Settings. Review and enable background routines with the API or `nixctl`.

[Read the full release notes and upgrade instructions](https://github.com/sianachi/nixsites/releases/tag/v1.0.0-rc.3).

## Properties

- date: 2027-01-01
- tags: sites; pets; cli; deploy; import
- title: January 2027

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

