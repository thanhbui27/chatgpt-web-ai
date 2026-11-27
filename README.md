# Workbench Agent — Phase 1

A local desktop coding-agent runtime using **ChatGPT Web** as its real reasoning provider. Electron + React + strict TypeScript; Playwright automates the normal browser interface. There is no API-key mode or mock provider in the desktop application.

## Run

Requires Node.js 22.12+ (Node 24 recommended), npm, Git for diff actions, and installed Microsoft Edge or Google Chrome. A ChatGPT account is required for the real-provider acceptance test.

```powershell
npm install
npm run dev
```

If your npm configuration blocks dependency install scripts, allow the Electron and esbuild installation scripts or run `node node_modules/electron/install.js` after installing. If neither Edge nor Chrome is available, run `npm run browser:install`. `WORKBENCH_BROWSER_CHANNEL=chromium` selects the downloaded browser. Windows defaults to Edge, then Chrome, then Chromium.

1. Click **Open a workspace** and select a local project.
2. Select **ChatGPT Web** and click **Connect ChatGPT**.
3. Complete normal login in the dedicated browser window. The app detects login automatically. CAPTCHA/MFA/security challenges require the user; there is no bypass.
4. Return to Workbench, enter a task, and click **Run task**.
5. Review requested commands in the approval dialog. **Allow once** authorizes that specific action; **Deny** returns a structured denial to the provider.
6. Follow the action timeline, current plan, changed-file diffs, command output, and provider events. **Cancel** aborts the task and stops its child processes.

Keep the task’s ChatGPT tab open and avoid sending your own messages or switching its conversation during the run. Each task owns a separate tab; every action result is sent back to that same tab. A safely identifiable `/c/...` URL is saved with the session.

**Normal Edge sign-in:** If a sign-in service refuses the automated browser, cancel the connection and click **Sign in with normal Edge**. This opens the same dedicated profile using the normally installed Edge executable, with no automation or debugging flags. Complete the website's normal sign-in steps yourself, close that dedicated window, then click **Connect ChatGPT**. Workbench reuses the profile through Playwright. An already-running everyday Edge window cannot be attached automatically; its authentication data is never copied. If the service still rejects login, stop and resolve it through the website's supported login flow. The app does not bypass authentication protections.

For the terminal acceptance profile, the equivalent preparation command is `npx tsx scripts/manual-login.ts`. Close any Workbench provider browser using the same profile before running it.

```powershell
npm test                 # Protocol, executor, policy, loop, persistence and DOM fixture tests
npm run build            # Strict typecheck + production bundles
npm start                # Launch the built desktop app
npm run test:desktop     # Real Electron window/preload/workspace-picker smoke test
npm run package          # Unpacked desktop distribution under release/
```

Browser fixture tests use Edge on Windows or downloaded Chromium elsewhere; override with `WORKBENCH_BROWSER_CHANNEL`. Tests use temporary workspaces and never need ChatGPT login. DOM fixtures verify transport behavior; they do **not** establish live ChatGPT compatibility.

## Real ChatGPT acceptance

**Phase 1 is only accepted after a real logged-in ChatGPT run changes a local project, verifies it, inspects Git diff, and reaches DONE.** A build or mock test result alone is not acceptance.

To create a small React/Vite workspace for desktop review:

```powershell
npx tsx scripts/setup-fixture.ts
```

Select the printed directory in the desktop app. The nested fixture uses this repository’s installed build dependencies, so it does not need an additional install. Submit:

> Create a simple todo list on the existing home page. It should allow me to add todos, mark them complete, and remove them. Keep the implementation simple. Make sure the project builds successfully. Inspect the Git diff before finishing.

The optional terminal acceptance runner exercises the **same real provider, agent loop, permissions, filesystem, and process executor**:

```powershell
npm run test:chatgpt
```

It creates a fresh fixture, opens a dedicated persistent browser, waits for manual login, asks for approvals in the terminal, and writes `.local/real-provider-evidence.json`. Exit code 0 requires successful reads, actual file changes, RUN_BUILD, GIT_DIFF, DONE, and a conversation reference. It persists the complete session timeline under `.local/app-data/sessions/`.

The desktop normally stores data under Electron’s OS application-data directory (`Workbench Agent`). To share the acceptance runner’s profile and history with the desktop, close one before starting the other and set:

```powershell
$env:WORKBENCH_DATA_DIR = Join-Path (Get-Location) '.local/app-data'
npm run dev
```

For the secondary acceptance, create another fixture, insert a TypeScript type error into `src/App.tsx`, and ask: “Find the cause of the TypeScript build error in this repository and fix it.” Verify the timeline contains a failed compiler/build result, a subsequent patch, a successful verification, Git diff, and DONE. For failure acceptance, the automated protocol-repair test demonstrates that a prose response executes zero actions, followed by a correction and valid action.

## Architecture

```
apps/desktop                 Isolated Electron preload, validated IPC, React review UI
packages/agent-core          Agent loop, bounded context, event bus, loop guards
packages/protocol            Strict action/result schemas and deterministic envelope parser
packages/providers           Provider contract/router; ChatGPT browser implementation
packages/executor            Scoped filesystem, patching, project detection, process ownership
packages/permissions         Risk classifier and authoritative action decisions
packages/persistence         Atomic local session snapshots
packages/shared              Cancellation, limits and redaction
```

The desktop uses `ProviderRouter` and `AgentProvider`; the core handles only normalized actions and provider input/output. ChatGPT selectors and browser logic are confined to its provider directory. The executor always validates schemas and applies the injected permission engine before dispatching. There is no DOM-to-shell path. Future providers implement the contract without changing the loop.

Canonical response:

```xml
<agent_action>{"id":"act_1","type":"READ_FILE","args":{"path":"src/App.tsx"}}</agent_action>
```

One envelope can contain `{"actions":[...]}`. All actions in a response are validated before any execute. Maximum batch size is 10. Execution is sequential. Surrounding prose is ignored; ambiguous envelopes, malformed JSON, unsupported arguments and duplicate IDs are rejected. The core sends a protocol correction, up to three repairs per invalid-response sequence.

`APPLY_PATCH` uses `{"path":"...","edits":[{"search":"exact old text","replace":"new text"}]}`. Every search must have one occurrence in the current intermediate content. All edits validate before a temporary file is atomically renamed over the original. Conflicts leave the original unchanged. CREATE_FILE is exclusive; MOVE_FILE does not overwrite; DELETE_FILE only accepts a regular text file and requires approval.

All 26 requested action types are implemented, including project-aware verification and Git read operations. Node scripts, Cargo, Go, .NET, and pytest.ini are detected conservatively. Unsupported verification returns `NOT_CONFIGURED`; no tools are installed implicitly. Git diff excludes untracked file contents, so inspect GIT_STATUS and file-modification cards too.

## Boundaries and operational limits

- File operations reject traversal, drive/UNC/device/alternate-stream paths, symlink/junction paths, `.git` internals and common credential filenames. Direct writes to hard-linked files are rejected. This is best-effort application scoping, not an OS sandbox against concurrent malicious filesystem changes.
- Shell commands can access resources outside their working directory. Every provider-requested shell/build/test command requires explicit approval, including familiar project scripts; scripts themselves can execute arbitrary code. System disk operations and recognized download-and-execute pipelines are blocked. No broad session approval is cached.
- Child process IDs are opaque, task-owned identifiers. Output buffers are bounded, command timeouts kill the process tree, and task completion/cancellation closes task-owned processes. Dev servers therefore last only for the active task.
- Reads are limited to 1 MiB files and 24k returned characters; multi-file reads total 32k; search results 100; listings 600 entries/10k visits; command streams 24k each; provider messages 100k. Truncation is explicit. Known secret patterns are redacted before provider feedback, UI events, and persistence; this is not a complete secret detector.
- Browser profile data remains private to the browser. The application does not extract cookies/tokens, invoke undocumented ChatGPT backend endpoints, or log raw provider responses. Normal website authentication and service restrictions still apply.
- Response completion requires a new assistant turn, final response controls, absence of the streaming control, and stable text. UI selector changes fail with a clear timeout rather than executing partial responses. Selectors are centralized in `packages/providers/chatgpt-web/selectors.ts`.
- Default guards: 80 provider turns, 200 actions, 5 consecutive execution failures, 3 protocol repairs, 3 identical actions without state change, 120-second command timeout, 1-hour task limit. `AgentLoop` takes configurable limits; `Executor` takes a configurable command limit.
- Session history is reviewable after restarting. Interrupted tasks become failed with an explanation; they are never automatically replayed. The provider supports a validated saved conversation reference, but the Phase 1 UI deliberately starts new tasks rather than guessing how to resume uncertain side effects.

Implementation references: [Electron security](https://www.electronjs.org/docs/latest/tutorial/security) and [Playwright persistent browser contexts](https://playwright.dev/docs/api/class-browsertype#browser-type-launch-persistent-context).
"# chatgpt-web-ai" 
