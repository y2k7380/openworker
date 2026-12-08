# OpenWorker OS v0.3 — Goal Kernel

This is an application-level, text-only prototype, not an independently bootable OS.

## Implemented
- Goal compiler: model generates 1–8 validated sequential steps.
- Role-separated text agents: planner, executor, reviewer, synthesizer; fresh sessions for calls. A reviewer uses the same configured model, not independent factual evidence.
- Bounded correction: one revision per rejected step, then needs_review. Final synthesis is also reviewed. Task checkpoints persist; interrupted runs are not automatically replayed.
- Universal memory: explicit user-entered records are stored outside the model's state, matched by simple terms and limited to four snippets. External endpoint use requires both task and run consent, and each memory record must separately opt in. Loopback routing is not network isolation. Memory and outputs are plaintext; no encryption or retention UI yet.
- Tool evolution: proposal and review ledger only. No generated code, installation, automatic activation or execution.
- Distributed computing: local device probe and offline candidate selection from user-supplied inventory. No authentication, networking, leases or remote job execution.

## Commands
From os/ using Node 22+:
```sh
node --test kernel.test.mjs
node scheduler.mjs selftest
node control.mjs remember "Film projects use Korean dialogue"
node control.mjs memory
node control.mjs propose-tool video-render "Render an approved timeline"
node control.mjs proposals
node control.mjs review-tool <proposal-id> approve-design "Review only"
node control.mjs probe
node control.mjs route ./inventory.json text
node scheduler.mjs submit --priority 7 -- "Draft a film production plan"
node scheduler.mjs queue
node scheduler.mjs dispatch
```
Install and configure the Harness SDK as in README.md before dispatch. For a compatible external model, submit with --cloud-ok and dispatch with --allow-cloud; the direct worker entry likewise requires task consent and --allow-cloud. Use a trusted loopback endpoint for local inference. No application action tools are registered.

## Validation
Five in-memory checks against the committed kernel source passed (revision, persistent rejection, final rejection, stale-node routing, invalid plan). A six-case Node test suite is provided but full Node filesystem tests and SDK integration have not been run in this environment: outbound GitHub checkout was unavailable. Cost/latency rise with the number of steps and review calls; no token budget enforcement yet. The next gates are live SDK tests, secure tool adapters, artifact verification, signed remote workers, and an authenticated desktop UI.
