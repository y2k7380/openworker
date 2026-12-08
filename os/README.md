# OpenWorker OS — v0.1 prototype

Goal: an AI-native operating environment where users submit goals rather than manually orchestrate applications. The existing OpenWorker desktop app and Rust Harness remain intact. This is an application-level OS layer, not a bootable operating system.

## Run the bootstrap

Use Node.js 22+ on a platform supported by the published Harness SDK. From this directory:

```sh
npm install @openworkerai/harness-sdk
node worker.mjs submit "Draft an actionable plan for organizing my project"
node worker.mjs list
node worker.mjs status <task-id>
```

Set OPENAI_API_KEY and OPENWORKER_MODEL in your private shell environment (not in Git). Then:

```sh
node worker.mjs run <task-id>
```

The prototype uses the Responses API provider documented in the upstream Harness README. An optional OPENWORKER_MODEL_URL selects a compatible endpoint. SDK installation and live integration must be tested on the target system before use. No external action tools are exposed yet. This prototype generates text results, not completed external work.

Task records live under ~/.openworker-os by default; OPENWORKER_OS_HOME can override this. Records are written via temporary files and rename. Each task has an exclusive claim file; interruption can leave an orphaned claim or running state. Never blindly retry uncertain outcomes. This prototype has no recovery UI, encryption, cross-user isolation or global concurrency controls. Keep its state private.

## Architecture and milestones

1. Runtime: persist goals, task lifecycle, execution events, cancellation, restart reconciliation, bounded retries and verification. Adopt stable public Harness APIs; pin a tested SDK/runtime pair. Existing desktop Python engine remains separate.
2. AI desktop: goal launcher, task center, artifacts, approval inbox, model settings, action log, and accessible Korean/English UI. Preserve native host app access.
3. Capability services: browser, files, shell, MCP, app adapters, model routing, and local compute. Each adapter declares permissions, side effects, timeout, cancellation and verification. Default deny; no automatic escalation. Application callbacks need their own isolation; workspace paths alone are not security boundaries.
4. Distributed workers: authenticated Mac, Linux and Windows nodes, least-privilege device identity, job leases, explicit data transfer and revocation. Use existing host drivers and apps.
5. Bootable Linux edition: evaluate a minimal Linux base, dedicated unprivileged desktop shell, signed updates, recovery image and hardware compatibility. Build a VM image before attempting physical hardware.

## Product goals

- A goal is the primary user-facing unit of work; apps are capabilities, not the primary workflow.
- Never label a plan as an executed task. Completion requires evidence appropriate to the task.
- Support local and cloud models through a provider abstraction; route by capability, privacy and budget.
- Approval for destructive or external side effects, with durable audit trails. No LLM can grant itself permissions.
- Preserve upstream MIT license notices and review the licenses of all distributed dependencies.

## Current scope

Implemented: submit/list/status/run CLI and persistent task records, initial text-only Harness integration. Not implemented: desktop shell, real tool execution, unattended worker daemon, job scheduling, secure remote nodes, bootable image. Live SDK tests have not yet run.
