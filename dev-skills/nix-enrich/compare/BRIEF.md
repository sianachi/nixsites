# Before and after: brief for one view

You judge ONE Nix view kind with the Enrich skill and build two standalone prototypes of it: the
view as it is today (before) and the view after Enrich (after). You work only inside your view's
folder under `/Users/osinachinwagboso/projects/Nix/.local/enrich/views/<kind>/`.

Hard rules:
- Read anything in `/Users/osinachinwagboso/projects/Nix`. Write ONLY inside your view folder.
  Do not edit repo source, do not run git commands that change anything, do not run test suites,
  typecheck, builds or dev servers, and do not start a browser. Other agents are working alongside.
- No attribution to any AI tool in anything you write.

## Steps

1. Read the skill: `/Users/osinachinwagboso/projects/Nix/dev-skills/nix-enrich/SKILL.md`. Follow
   its steps 1 to 4 for your view kind. Also read
   `/Users/osinachinwagboso/projects/Nix/dev-skills/nix-interaction-principles/SKILL.md`: it
   governs how anything you build behaves.
2. Inventory the real view from its source (paths are in your task). Read the code fully enough
   to know every control, gesture, shortcut, empty state and saved setting. Cite `file:line`.
3. Write `judgement.json` in your folder, exactly the shape in the skill, plus two extra top-level
   fields: `"title"` (the view's display name) and `"summary"` (two sentences: what the switcher
   finds, and what Enrich changes). 12 to 20 table-stakes rows. 3 to 5 enrichments with
   `"inAfter": true` for the ones your after.html really has.
4. Build `before.html`: a faithful working replica of the view as the code draws it today, with
   the layout, controls and behaviours the inventory found, and nothing the real view lacks. A
   missing feature must be missing here too. Faithful beats pretty.
5. Build `after.html`: a copy of before.html with ONLY the picked enrichments added. Everything
   before.html could do, after.html still does. Each enrichment follows the interaction
   principles (shown in place, undo toast for reversible actions, hover and press states, works
   by keyboard, phone/tablet/desktop).
6. Re-read both files once for JavaScript errors and broken references, and check each
   enrichment in the judgement is really present in after.html (set `inAfter` truthfully).

## Prototype rules

- Each file is one self-contained HTML document: inline `<style>` and `<script>`, no build step,
  no network, no external libraries, fonts or images. It must work opened from `file://`.
- Start each file with:
  `<link rel="stylesheet" href="../../shared/base.css">` and `<script src="../../shared/data.js"></script>`.
  `base.css` has the Nix colours, type sizes, `.btn`, `.input`, `.card`, `.chip`, `.toast`;
  `data.js` sets `window.NIX_SAMPLE` (six tasks with ten fields, messages, habits, files).
  Read both before you start. Use the CSS variables, never hard-coded colours.
- State lives in memory (copy the sample into a variable); a reload resets it. No localStorage.
- The view fills the iframe it is shown in and works at 390, 820 and 1280 px wide with no
  horizontal page scroll. Touch targets 44 px on coarse pointers.
- Draw only the view (its toolbar and content), not Nix's sidebar or page chrome.
- In after.html, mark each enrichment's root element with `data-enrich="<short id>"` and use the
  same id as `"id"` on that enrichment in judgement.json, so the compare app can point at it.
- Plain, short interface wording in sentence case.

## Report (keep it under 200 words)

The reference class, the before and after scores, the enrichments you built (one line each), the
table stakes you left for later or ruled out, and anything in the real view's code that looked
like a bug.
