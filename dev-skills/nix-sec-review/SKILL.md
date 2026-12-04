---
name: nix-sec-review
description: The Nix-specific boundaries a security review walks. Use for any [SEC] review, and when a change adds or alters a trust boundary - auth, token scopes, permissions, locks, sharing or public links, what a pet or assistant can reach, imports and parsers, outbound fetches, site builds, /internal.
---

# Security review for Nix

A generic review finds the check a diff removes. This list is for the check a diff never had: a
new path that reaches data without passing a **boundary** every older path passes. For each
boundary the diff touches, find a sibling path that already enforces it, then name the request an
attacker sends on the new path and the line that refuses it. A boundary with no refusing line is
a finding.

## Three passes

Make all three before writing a finding; each catches what the others miss.

1. **Inputs.** For each boundary below that the diff touches, do the sibling comparison above.
2. **Outputs.** List every place the change writes or shows data: a reply, a thread, a
   notification, a row or rollup, an export, a published site, a log. For each, name its
   **audience**, then check that every input it can carry was readable by that whole audience. A
   path that reads with one person's access (their unlocks, their private items, their
   memories) and writes where others read is a leak, even when every read was allowed.
3. **Moved checks.** When the change does on the server, or unattended, what a person's browser
   did before, list every check the browser path made (previews, confirmations, fences, gates on
   kinds of write) and find each one on the new path. A check left behind is a finding.

## Boundaries

**Tenant and workspace.** Core is the only permission authority and filters inside the query; RLS
context is `SET LOCAL`. An id taken from a request body, a saved query, a view definition or a
link is resolved against the caller's workspace membership again, never trusted because its
parent was readable.

**Item locks and workspace passwords.** A lock covers the subtree and is per credential. A locked
item shows its own row (title and a `locked` flag); its body, descendants, views, rollups and
files are withheld. Unlocks live on the credential: a turn token carries none, but a tool the pet
runs in the owner's browser reads with the owner's unlocks, so its result can hold locked content
(flagged `lockedContent`) that must stay out of anything others read. A password-closed workspace
answers 423. Every read path over items applies both: search, queries, rollups, backlinks,
exports, sync, site builds, pet reads (`IItemLocks`, `IWorkspaceLocks`).

**Withheld from pets.** `WithholdFromPets` is a separate item setting, enforced per path, in about
twenty places. A turn token is bound to the person, not a workspace, so any route it can call must
drop withheld items itself. A new pet-reachable read that filters only locks is a leak.

**Tokens.** Each route has one class in `AccessTokenScopePolicy.Classify`; scopes are independent,
not ordered. Token management, credentials, OAuth consent and tenant people and settings refuse
every token. Item locks and workspace unlock need `write`; setting or removing a workspace
password needs `admin`. Check the trailing-slash and method variants of a new route.

**Pets and assistants.** Three separate gates:

- every turn-token request: `PetTurnPolicy` (the human-only list, mirrored in `operations.ts`
  with a shared fixture) plus the token's read, write or admin mode;
- plan and action dispatch only: the mode in `pet-capabilities.json`, and a binding to the exact
  approved request and item revisions (`PetActionRequestBinding`);
- look tokens: a default-deny route allowlist bound to one workspace (`PetLookPolicy`).

The companion's own refusal is a courtesy: a finding stands when Core alone would allow the call.
When two gates disagree about a route, that is a finding.

**Sharing content with a model provider.** Item text reaches a provider only under a consent
grant pinned to the turn (`PetDisclosureConsentGuard`). A new route that sends content to a model
calls the guard.

**Unattended writes.** Routines write without a per-change approval only within the kinds the
owner chose, inside the routine's scope item, under a row cap. Event-started runs and
agent-addressed turns hold their changes for approval. The monthly budget applies on every
unattended path; message-started turns also carry the hop limit and the per-token daily cap, and
rule-started runs the per-rule daily and hourly caps. A new unattended path names its cap.

**Untrusted content reaching a model.** Web pages, imported documents, file text, messages from
other pets or tokens, and anything a teammate wrote are data. Trace where such text can become an
instruction: a memory save, a rule or routine, a message to another pet, a tool argument. Trust
comes from who wrote the message being answered, checked at each hop: a turn chained from a
pet's reply was not asked for by a person.

**New item kinds and body types.** An item that is not an ordinary page (a message, an artifact,
a chat) is still an item: generic routes can create, move, trash, rename and re-parent it, and
views, rollups, search, exports, templates and site builds will pick it up. Check each generic
path either handles the new kind or refuses it.

**Outbound fetches.** For a URL that a person or a model supplies, the model to match is the web
reader: redirects followed by hand, the URL checked on every hop, the resolved address checked at
connect time (`PetWebEgress`). Remote MCP refuses redirects outright. Worker transfers go only to
capability URLs on an origin allowlist. OAuth redirect URIs are validated by syntax (printable
ASCII, https or loopback http, no fragment or userinfo) and must equal a registered URI exactly.
A second service's check does not excuse dropping the first.

**Files.** Bytes move through signed capability URLs: one object, one verb, minutes of lifetime.
Public file serving goes through `PublicFileAccess`. Review states gate a public file only when
the item has them on, and inline images are exempt: say so when a change lets a token's upload
reach a public surface.

**Anonymous routes.** Public links, public notes, forms and calendar feeds sit outside the
signed-in unit of work and return a bare 404 for anything hidden or locked. A new anonymous
route, and any route that checks a password or exchanges a token, carries a named rate limit.

**Browser sessions.** Data routes under `/api/v1` take a bearer token. A route that authenticates
by the session cookie (sign-in, session and credential routes, pet-plan decisions) calls
`BrowserAuthEndpoints.HasSameOrigin`, directly or through `BrowserAccess.VerifyAsync` with
`requireOrigin: true`. Return paths go through `ReturnToPath`.

**Service boundaries.** `/internal` needs the shared secret; a route acting for a user also
validates the forwarded user token. A worker's delegation is read-only and bound to its job,
execution and workspace; tenant and actor come from the lease row, never from the job payload.

**Parsers of uploaded input.** Importers run inside Core with no isolation, so their bounds are
the boundary: size, nesting depth, entry count, expansion ratio, no DTDs, no network code.

**Sites.** The serving process holds no database or Core credential. Core decides what a build
contains. Custom-layout builds are flagged `sandboxed` and served without same-origin access.

**Item protections.** `no_delete`, `no_children` and `managed_by` hold on every write path: bulk
operations, sync replay, automations and pet actions as well as the plain routes.

**Database.** Apply the `nix-migration` rules.

**Native shells.** The navigation allowlist and the store's origin binding are the boundary.

**Audit.** Tenant admin, people, tenant-setting, public-link, site-approval, agent-policy and
workspace-password changes write `audit_event` rows. A new change of that weight writes one too.

## Report

One finding per defect, most severe first: severity (High, Medium, Low), `file:line`, the concrete
request or input and what it returns, and the smallest fix. Rate what is exploitable today apart
from what only removes a second line of defence. Then list every boundary walked with no finding,
and say plainly what was read but not run.

A change to an auth boundary needs the owner's approval before merge, whatever the findings.
