# OS Approval Manager

The OS owns approval policy for integrated tool requests, rather than asking the user on every low-risk operation. A model cannot create or extend grants. This is an application-level broker, not a replacement for macOS, Windows or Linux security policy.

## Computer Use (connected)
From os/:
```sh
node computer.mjs grant <proposal-id> <reviewed-digest> 60
node computer.mjs grants
node computer.mjs plan-auto <task-id> /absolute/trusted/workspace
node computer.mjs auto <proposal-id>
node computer.mjs revoke <grant-id>
```
Each grant binds one proposal, its digest, task, workspace, action and input hash for 1–120 minutes. Existing kind/workspace-only grants require reapproval. Eligible kinds are terminal.probe, blender.frame and resolve.inspect. The permanent execution claim prevents reuse after success, failure or interruption. Revocation affects subsequent evaluations.

## Other agent runtimes
approval-broker.mjs exports runWithOSApprovals for the OpenWorker Harness SDK approval interruption protocol. A host must supply a trusted adapter/agent/workspace identity and a fixed, audited catalog of eligible tools and fingerprints. It checks an exact grant before responding once; unknown/sensitive requests remain pending with a checkpoint for the host to present and persist. It does not treat questions as approvals and cannot override SDK hard floors.

Example trusted catalog:
```json
[{"adapter":"harness","tool":"app.lookup","fingerprint":"v1","risk":"read","hardFloor":false}]
```
Example request:
```json
{"taskId":"c426d922-2114-4bc0-b692-033c54115103","adapter":"harness","agent":"creator-v1","workspace":"/trusted","tool":"app.lookup","fingerprint":"v1","args":{"name":"scene"}}
```
Owner-only CLI:
```sh
node permissions.mjs inspect request.json catalog.json
node permissions.mjs grant request.json catalog.json <reviewed-key> 60
node permissions.mjs list
node permissions.mjs revoke <grant-id>
node permissions.mjs audit
```
The key binds the task ID, adapter, agent, workspace, tool, descriptor fingerprint and canonical arguments. A changed request requires new approval. The SDK bridge consumes each qualified interaction once. Catalog and policy storage belong outside model-controlled workspaces. Hosts enforce native filesystem and network permissions.

## Boundaries and testing
The public Harness approval bridge is installed in the worker and computer planner. Both use an empty tool catalog. The native Reviewer and sandbox retain their policy decisions. The local owner CLI and authenticated Office UI can approve reviewed computer proposals. The host still trusts its local owner, OS filesystem permissions and executable configuration. See the development matrix for executed checks and integration boundaries.
