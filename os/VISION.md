# OpenWorker OS v0.2 — independent design adoption

References (design concepts only; no third-party source copied):
- https://github.com/agiresearch/AIOS : resource-aware scheduling.
- https://github.com/jaylfc/taOS : local-first data, device inventory and replaceable frameworks. taOS is AGPL-3.0-or-later; do not import its source into this MIT-based extension without review.
- https://github.com/viralcode/tensoragentos : Linux boot and desktop integration.
- https://github.com/Aitherium/awnix : leases, evidence and recovery rather than blind retry.

## Implemented prototype
Run with Node 22+ from os/:
```sh
node scheduler.mjs selftest
node scheduler.mjs resources
node scheduler.mjs submit --priority 7 -- "Draft a production plan"
node scheduler.mjs queue
node scheduler.mjs recovery
```
To dispatch, install the SDK and configure the compatible model as described in README.md. By default only a loopback endpoint is eligible; for a cloud task both submission with --cloud-ok and dispatch with --allow-cloud are required. Use a trusted Responses-compatible local endpoint and appropriate local credential. A loopback endpoint can still proxy traffic; this is a routing policy, not network isolation. The legacy worker.mjs direct run bypasses this scheduler policy; do not expose it as an untrusted API. The scheduler dispatches one task at a time, aging queued priorities to avoid starvation, records IDs and outcomes in scheduler.jsonl, and does not automatically replay interrupted claims. Task content/results are still stored in plaintext in the private state directory. If a lock remains after a crash, inspect live processes and reconcile the task before any manual cleanup.

The Linux service template is optional and not installed or enabled by default. To use after validating the runtime, install the os directory and its SDK dependencies under ~/.local/share/openworker/os, create a private chmod-600 ~/.config/openworker-os/runtime.env (systemd EnvironmentFile syntax, with model configuration and loopback URL), and review the unit before placing it in ~/.config/systemd/user/. It executes one dispatch per start; no timer is enabled. NoNewPrivileges is not a full sandbox. A timeout or interruption may require manual recovery.

## Next implementation gates
1. Make scheduler the sole execution ingress; enforce network and capability permissions inside the runtime. Add cancellation, reconciliation UI, idempotency and durable event storage.
2. Add signed device registration and heartbeat, resource capability probes (GPU/MLX, storage, applications), remote execution via mutual authentication, job leases, explicit artifact transfer and revocation. Inventory is currently local only.
3. Add goal-centric UI, workspace and app manifests, portable memory outside framework-specific state, provenance and user-controlled retention. Register CreatorM3, Nod and other tools as scoped capabilities.
4. Build an unprivileged Linux desktop VM; choose immutable image base and implement signed updates, snapshot/rollback and verified boot before physical installs.

## Validation status
Four pure scheduling decision checks ran before commit. The CLI also includes seven self-test assertions for execution with Node. Full Node CLI, live SDK calls, Linux systemd service, remote workers and boot images have not been tested. No remote worker, persistent memory engine, automatic rollback, OS image or GPU routing exists yet.
