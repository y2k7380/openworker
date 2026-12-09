# OpenWorker OS v0.4 — Computer Use

An opt-in, local, one-action-at-a-time broker integrated with existing task IDs. It does not automatically execute arbitrary model commands. The original text-only scheduler remains unchanged.

## Setup
Node 22+, existing Harness setup (for AI proposals only), and optionally:
- Browser: npm ci, then npx playwright-core install chromium. OWOS_CHROMIUM can select an installed trusted Chromium executable.
- Codex / Claude: OWOS_CODEX and OWOS_CLAUDE select trusted native executables for version probes.
- MCP: OWOS_PYTHON selects the Python environment containing the MCP SDK. OWOS_MCP_URL selects a loopback Streamable HTTP server for tool discovery.
- Blender: set OWOS_BLENDER to the absolute trusted Blender executable.
- Terminal probe: node works out of the box; set OWOS_PYTHON, OWOS_FFMPEG or OWOS_FFPROBE for other probes.
- Resolve: set OWOS_PYTHON and configure local Resolve Studio scripting, including trusted RESOLVE_SCRIPT_API, RESOLVE_SCRIPT_LIB and PYTHONPATH as required by the installed version. Open the desired project and timeline. Render requires an existing trusted render preset. Consult the installed Resolve scripting README for version compatibility.

## Workflow
From os/:
```sh
node scheduler.mjs submit -- "Capture https://example.com"
node computer.mjs plan <task-id> /absolute/trusted/workspace
# Or create a JSON action manually, then:
node computer.mjs propose <task-id> /absolute/trusted/workspace action.json
node computer.mjs show <proposal-id>
# Review the exact request and digest printed at proposal time, then explicitly execute:
node computer.mjs run <proposal-id> <approval-digest>
node computer.mjs evidence <proposal-id>
```
For a cloud proposal, task submission must include --cloud-ok and plan must include --allow-cloud. The planner only receives the task goal. The actual action and evidence are local; they are not automatically sent back to the model. A manual proposal does not require model credentials. Execution status is independent of the original text task status, linked via taskId.

Example action JSON:
- {"kind":"terminal.probe","program":"node"}
- {"kind":"codex.version"}
- {"kind":"claude.version"}
- {"kind":"mcp.inspect"}
- {"kind":"browser.capture","url":"https://example.com","steps":[]}
- {"kind":"blender.frame","input":"scene.blend","frame":1}
- {"kind":"resolve.inspect"}
- {"kind":"resolve.render","project":"My Project","timeline":"Timeline 1","preset":"My Preset"}

## Execution boundaries
- Exact proposal digest and exclusive one-time claim. Never replay after a crash or uncertain result. Inspect evidence and application state before creating a new proposal.
- Fixed executable and argument templates, no arbitrary shell or model-generated scripts.
- Browser is a fresh headless Chromium context, no existing Chrome session, login or unrestricted network access. Same-origin GET/HEAD request routing is best effort, not a network sandbox; redirects, DNS, browser features and GET side effects remain risks. Do not submit secrets or target untrusted/intranet sites. Cross-origin assets may fail. Browser clicks/fills are limited to six reviewed steps.
- Blender main input must be workspace-relative and match the proposed SHA-256. Use trusted files only; external assets, linked data, add-ons, native applications and OS privileges are not isolated. No automatic script execution. One PNG frame only.
- Resolve may modify render settings and queue. Do not use a concurrently edited project. A timeout can leave Resolve rendering; inspect its queue rather than retrying. Preset/codec behavior depends on installed Resolve. No project editing or timeline generation yet.
- Output evidence includes artifact byte size and SHA-256, not semantic video/image quality. All state is plaintext under the private state directory. Trusted local operator and binaries are assumed; no hostile multi-user protection, process-tree sandbox or encrypted state.
- No full-screen mouse/keyboard desktop control, browser CDP attachment, remote worker or automatic action chaining yet.

## Verification
See [the qualification matrix](DEVELOPMENT-2026-12-09.md) for local executions, browser interactions and remaining target-device checks.

References: https://playwright.dev/docs/api/class-browsercontext ; https://docs.blender.org/manual/en/latest/advanced/command_line/render.html ; installed Resolve scripting docs.
