# OS Approval Manager

The OS owns approval policy for integrated tool requests, rather than asking the user on every low-risk operation. A model cannot create or extend grants. This is an application-level broker, not a replacement for macOS, Windows or Linux security policy.

## Computer Use (connected)
From os/:
```sh
node computer.mjs grant terminal.probe /absolute/trusted/workspace 60
node computer.mjs grants
node computer.mjs plan-auto <task-id> /absolute/trusted/workspace
node computer.mjs auto <proposal-id>
node computer.mjs revoke <grant-id>
```
Grants are limited to 1–120 minutes and an exact workspace. Eligible kinds are terminal.probe, blender.frame (hashed input, trusted project only), and resolve.inspect. Browser actions and Resolve rendering remain manual. The user must explicitly enable the initial standing permission. Expiry/revocation affects subsequent evaluations, not in-flight execution.

## Other agent runtimes
approval-broker.mjs exports runWithOSApprovals for the OpenWorker Harness SDK approval interruption protocol. A host must supply a trusted adapter/agent/workspace identity and a fixed, audited catalog of eligible tools and fingerprints. It checks an exact grant before responding once; unknown/sensitive requests remain pending with a checkpoint for the host to present and persist. It does not treat questions as approvals and cannot override SDK hard floors.

Example trusted catalog:
```json
[{"adapter":"harness","tool":"app.lookup","fingerprint":"v1","risk":"read","hardFloor":false}]
```
Example request:
```json
{"adapter":"harness","agent":"creator-v1","workspace":"/trusted","tool":"app.lookup","fingerprint":"v1","args":{"name":"scene"}}
```
Owner-only CLI:
```sh
node permissions.mjs inspect request.json catalog.json
node permissions.mjs grant request.json catalog.json <reviewed-key> 60
node permissions.mjs list
node permissions.mjs revoke <grant-id>
node permissions.mjs audit
```
The key binds the adapter, agent, workspace, tool, descriptor fingerprint and canonical arguments. A changed request requires new approval. Only audited read/local-output classifications qualify for standing permission. Catalog and policy storage must remain outside all model-controlled tool workspaces, and hosts must enforce their own filesystem/network permissions. Do not expose owner commands to agents.

## Boundaries and testing
No blind Yes/Allow clicking or UAC/TCC/sudo bypass. File deletion, external sends, payments, privileged changes and unknown tools require their native policy/human review. No Codex, Claude Code, OpenClaw or desktop dialog connector has been wired yet; each needs its supported approval interface. The Harness bridge exists as an integration function, not a globally installed handler. Local single-user prototype: grant checks and revocation are not transactional with execution; not production security isolation. Six pure Computer Use policy checks passed. The Node regression suite and live SDK integration still require testing.
