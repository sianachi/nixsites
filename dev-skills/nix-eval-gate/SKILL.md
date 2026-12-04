---
name: nix-eval-gate
description: Run the pet chat eval gate. Use after changing what the pet's model sees - the companion's instructions or built-in skill text, the tool catalog or a tool description, or what a pet read returns - and before committing such a change.
---

# Pet eval gate

`scripts/eval-gate.sh <profile> <workspace-id> <pet-id> [case-or-prefix]` runs the chat suite
against a live stack with a real model and compares it with the committed **baseline**
(`packages/structure-spec/evals/chat/baseline.json`). Read the script header for flags.

The gate is **loose**. It fails only when a case that passed every baseline run now passes none,
or when the mean pass rate drops by more than about four cases' worth on the whole suite. A case
falling from 2/2 to 1/2, or a total two passes lower, exits 0. So the exit code is the floor, and
you read the per-case table yourself: every case that lost a pass is yours to explain.

## Before running

- The stack under test runs your change: confirm the companion process restarted after the edit
  (check its start time), since a stale process scores the old prompt.
- The pet has a connected model provider and enough budget.
- The workspace is used for nothing else. The script approves every write a case makes, and
  every case resets and archives the pet's conversation there. The run refuses a conversation
  that holds messages or a pet that is mid-turn. Use a workspace and pet made for the gate, on a
  local stack only.
- Raise `Nix__RateLimits__WritesPerMinute` in the local API's environment for a whole-suite run.
  Without it, run one case or prefix at a time.

## Run

1. Run the cases your change bears on first. A prefix needs a quoted trailing star (`'w-8-*'`);
   without it the value is one exact case id. Find the ids in `evals/chat/cases.json`. Read each
   failure's reply before rerunning.
2. Run the whole suite once (`RUNS=2`, the default).
3. A case that fails in one run and passes in the other is noise only when it also flickers on the
   base commit. Check by running that case on the base before calling it noise.

## Re-recording the baseline

`RECORD=1` over the whole suite; the script refuses a subset. Re-record only when the suite's
cases or fixtures changed, or the score rose and the change is going in. Recording does not check
the score, so compare the new file with the old before committing it: a lower score is recorded
only with the owner's say, and otherwise you fix the prompt or report the regression.

## Report

State the score against the baseline (passes out of total), each case that changed either way with
one line on why, and the model used. When the gate could not run (no provider, no stack), say so:
an unrun gate is owed, and the hand-off note lists it.
