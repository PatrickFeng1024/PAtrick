# PAtrick

[简体中文](README.zh-CN.md)

![PAtrick logo](docs/designs/设计资产/v2/logo-still.svg)

**Your judgment. Delivered.**

PAtrick is your local AI counterpart. It learns your preferences, applies your judgment, and works with AI agents to get things done. Each delivery gives you a chance to refine how it handles the next one.

[Explore the desktop preview](desktop/v3) · [Mac test results and limits](desktop/v3/ACCEPTANCE.md) · [Product design](docs/requirements/PAtrick产品设计-V3.0.md) · [Architecture](docs/plans/PAtrick技术设计-V3.0.md) · [Figma](https://www.figma.com/design/9LYIMyfiII47LICyqeXhRp/PAtrick?node-id=38-4749)

> “Update the public guide and leave the internal version alone. Have a second agent check the result.”

Choose both folders, send the request, and review the plan. Give write access to the public copy only. Follow Codex and Antigravity in the same conversation. When a trade-off comes up, compare both options or type the exact reply you want the agent to receive. Inspect the changed files before writing anything back.

**Let routine calls go through. Keep the tricky ones.**

If your team exports tables as CSV, PAtrick can answer “CSV” when an agent asks, or request a correction when a draft says XLSX. A matching active rule shared with that agent works in both read-only and writable tasks. Agents can edit the approved working copy. Writing back to the originals still requires your approval. Evaluation and adoption are optional. Project scope, exceptions and your instructions for this task still apply.

The conversation shows your exact input and each agent’s replies. Your messages appear in blue. Agent replies sit on the conversation background. Green marks automatic replies and decision cards. Hover over a message or focus it with Tab to see who sent it and when, copy text or code, or inspect the original message.

Use the arrow inside the composer to send. It turns into a stop button while the agent works. Add up to four UTF-8 text files (32 KiB total), review permissions and choose the lead model in place. On Apple silicon, dictate locally and edit the text before sending. The context ring shows the last reported token usage when available.

Web research is on by default. When a decision needs research, an authorized Codex or Antigravity agent can search using public keywords. Review the actual queries, links, excerpts and tradeoffs behind two options. If a search fails, the card tells you what evidence was available. Agent-supplied references still need checking.

**What stays with you**

Your preferences and decision rules live in local Markdown files. Open one in your editor, correct it, or take it to your next model. Past conversations are optional. You choose what to import and which suggestions to keep. Connected agents can process approved content online.

**Start with decisions you already made**

At first launch, choose whether to import active and archived conversations from Codex or Antigravity. PAtrick opens the local Antigravity CLI and desktop indexes in read-only mode and considers only user messages. A shared computer can contain several accounts. Check the author and project before saving a suggestion. The learning panel flags incomplete or outdated indexes.

**Decide from your phone**

Pair your own Feishu chat in Settings under Mobile chat, then enable decision cards. Compare the trade-offs or type your own answer. The first answer saved from either desktop or Feishu wins. PAtrick updates outdated cards when the connection returns.

**Try V3 on a Mac**

[Download the Apple silicon preview and checksum](https://github.com/PatrickFeng1024/PAtrick/releases/tag/desktop-3.0.0-preview.9). Verify the download, then unpack the `.dmg.zip` in Finder to keep the green P on the installer. Open the disk image and drag PAtrick into Applications. The app includes its runtime. This preview uses an ad hoc signature and has no Apple notarization. macOS may block the downloaded app. The first launch may take more than two seconds.

**Run from source**

Use Node 26. From [desktop/v3](desktop/v3), run `npm ci` and `npm start`. You can skip history import and explore with an empty workspace. To run a task, sign in to a supported CLI and enable it in Settings. Run `npm test` for offline tests or `npm run pack:mac` for a locally signed test build.

Run `npm run test:acceptance` in `desktop/v3` to replay [four synthetic workflows](desktop/v3/ACCEPTANCE.md) covering history import, replies, decisions and ongoing learning.

V3 is a development preview. Change either default in **Settings → Task allocation**. Upgrades keep saved choices. To use both new defaults, choose **Restore defaults** in that panel and save. Approval and delivery sign-off stay with you. The guide and screenshots below cover the earlier web workbench.

---

## What it is for

PAtrick is intended to research your work and ask only when a real trade-off needs your judgment. A decision card presents two concrete options, A and B, with evidence, benefits, and costs, plus **Custom decision** for a custom answer. After your answer is verified, the intended flow resumes the same work with the applicable authorization.

The planned first workflow starts with a change in an approved `productIdeas` directory. Delivery is the creation and verification of the proposal pull request (PR). [Product design v2.6](docs/designs/PAtrick产品设计.md)

## How a piece of work moves

The following describes the intended end-to-end flow. The automatic handoff from an approved source change to a work item is not wired yet.

1. PAtrick captures an approved source change and researches it against the applicable evidence and standards.
2. Work proceeds within its delegated scope. If a consequential choice is still open, PAtrick preserves its progress and asks for a decision.
3. A verified answer resumes that work. With the required authorization, the publisher opens the proposal PR and reads it back to verify what was delivered.
4. Reviews, revisions, and observed outcomes feed the original case. A proposed change to a standard stays a candidate until it passes evaluation and is adopted.

![Ongoing work after a decision](docs/designs/设计资产/v2/Figma-en-ongoing-updated.png)

*Figma design reference for Ongoing. The v2.6 design index retains this v2.5.1 export.*

## The workbench

### Needs decision

Compare the options and evidence for an open trade-off, then submit your decision.

![Needs decision with a decision card](docs/designs/设计资产/v2/Figma-en-conversation.png)

*Figma design reference. The v2.6 design index retains this v2.5.1 export.*

### Ongoing

Follow the same work from its current stage through blockers, verified delivery, and history.

![Ongoing work list](docs/designs/设计资产/v2/Figma-en-ongoing.png)

*Figma design reference. The v2.6 design index retains this v2.5.1 export.*

### Standards

See the active criteria, proposed revisions, and the evidence used to evaluate a change.

![Standards page](docs/designs/设计资产/v2/Figma-en-standards.png)

*Figma v2.6 design reference.*

### Knowledge

Find a claim, check its verification status, and trace it back to the source revision.

![Knowledge page](docs/designs/设计资产/v2/Figma-en-knowledge.png)

*Figma v2.6 design reference.*

### Delegation

Review the scope, actions, budget, and expiry you authorized and preview changes before applying them.

![Delegation page](docs/designs/设计资产/v2/Figma-en-delegation.png)

*Figma design reference. The v2.6 design index retains this v2.5.1 export.*

### System

Review service health, notifications, change receipts, and a scoped diagnostic preview. Running the checks reports the status of the network, the three executors, the collection sources, the recovery gate and the host with its backup targets.

These checks describe the existing candidate. The native Mac target reports readiness for each CLI capability and the same-host recovery targets.

![System page](docs/designs/设计资产/v2/Figma-en-system.png)

*Figma v2.6 design reference.*

### Stats

Review recent activity, completed work, and the knowledge and standards you have accumulated.

![Stats page](docs/designs/设计资产/v2/Figma-en-stats.png)

*Figma design reference. The v2.6 design index retains this v2.5.1 export.*

## Knowledge and standards

Use Obsidian when you want to edit originals, supplements, or standards drafts. The target service processes a connected, authorized Vault in the background even when the editor is closed. In PAtrick, follow the exact revision through collection, knowledge verification or standards evaluation, adoption, and the separate update to the generated Vault view. Directory collection requires a trusted reader. The automatic handoff from approved directory changes to work items is still pending.

![Adopted standard and Vault update status](docs/designs/设计资产/v2/Figma-en-edit-standard-adopted.png)

*Figma v2.6 design reference showing the Standards adoption state.* [Obsidian setup and rehearsal evidence](docs/operations/obsidian-install-report.md)

## Settings

- **Collection** lets authorized users add RSS feeds, web pages, GitHub repositories and approved folders, preview their scope, and enable, pause, or disconnect them. A GitHub source reads the live GitHub API with a staged token. A folder source is read through a reader that resolves every path one component at a time, never follows a link out of the approved root, reads through the descriptor it opened and bounds what it reads. Activation and the first successful collection have separate receipts.
- **Work materials** reviews an already registered Obsidian Vault connection and its permission checks before confirmation. It also registers the approved work directory: the folder is previewed on this device first, confirmed before it collects, and afterwards paused, retimed or disconnected. The editor and the material are reported separately, so a missing desktop app never reads as a missing library.
- **Execution** runs a check of the three backends by reading trusted host observations for Codex CLI, Grok Build, and DSH. Settings reports missing observations as blocked. The default check starts no CLI or paid probe. [Settings and acceptance status](docs/operations/settings-report.md)
- **Operation & backup** shows the registration and targets for host, network repair, backup, and restore actions. Available network and recovery actions use the trusted confirmation flow. The host check reports the registered targets and the last observation.
- **Interaction** supports initial Feishu setup, pairing, and a sample test preview when the required host capabilities are registered. Sending and verifying the test require a transport. Re-pairing an existing connection goes through a trusted change that drains the active connection first.
- **Preferences** saves language, reduced motion, the notification level, and quiet hours for the account.
- The settings home ends with a readiness summary that says where each entry comes from: detected on this device, suggested and still missing, your own choice, or inherited from the host.

![Settings overview with a Vault permission issue](fixtures/screens/baselines/en-settings-overview.png)

*T24 runtime reference: a fresh service projection and a Vault permission issue in a synthetic fixture.* [Settings capture record](fixtures/screens/visual-environment.json) · [Feishu setup and current evidence](docs/operations/feishu-setup-report.md)

## Install and run

### Signed Mac installation

The first-release target runs natively on one registered Mac. Docker, Lima, and all other VM or container paths are completely removed from installation, startup, on-demand execution, and fallback. One signed installer automatically selects `arm64` or `x64` and supplies a pinned Node runtime, the matching native SQLite module, the Web workbench, and Autoloop. It configures `launchd`, a local HTTPS origin shared by the Web app and API, and owner passkey enrollment. Signed `local_only` RecoverySets stay on that Mac for isolated same-host recovery. [Runtime build](docs/operations/runtime-build-report.md) · [Recovery and upgrades](docs/operations/恢复与升级.md)

The target workbench opens with zero execution CLIs and shows status and configuration sources. When you first need a model, choose one CLI. Reuse a compatible installation or install just the selected backend, then connect its dedicated execution account and authorize a verified capability. Codex CLI is first in line for acceptance and uses PAtrick's bundled knowledge MCP. Connect Feishu, an editor or Vault, corporate VPN, and GitHub PR delivery as needed for each feature. Private source reads and PR writes use separate grants.

Work within a valid grant and verified capability proceeds automatically. If a step needs broader access, a new external write, or additional spending, the authenticated workbench shows the scope, target, version, diff, and cost. You can allow the action once or grant a scoped, time-limited project delegation. Host acceptance must verify enforced file and network limits for the executor and its subprocesses before enabling the capability. Refusing or deferring blocks that step and the work that depends on it. Settings shows any missing host evidence. [Settings and authorization](docs/operations/维护手册.md#按功能接入与授权)

Signed `arm64` and `x64` candidates have passed signature verification. The records also cover partial system-domain installation and startup, and an upgrade preflight on a registered Mac. The source candidate remains `installable: false`. Full host acceptance is pending. The first live check starts on a clean Mac and reaches the workbench with zero CLIs, authorizes only Codex and one sample to draft a proposal, denies an out-of-scope action, and resumes after reboot. [Release evidence](docs/operations/release-report.md) · [First live acceptance](docs/operations/维护手册.md#首项真实验收)

### Run locally

The local profile runs directly on the host (no Docker, Lima, or VM required): the service, the pinned Autoloop Hub, and the built workbench run on one machine, bound to loopback with the owner trusted. It needs no Alpaca account and no Passkey ceremony. The hardened profile is unchanged. Run these commands at the repository root.

```text
npm run setup
npm run doctor
npm start
```

Open `http://127.0.0.1:7777`. `npm run setup` checks Node and system prerequisites, installs or rebuilds workspace and native SQLite dependencies, builds the web workbench, downloads and SHA-256-verifies the pinned Autoloop Hub into the data directory, and optionally installs CLIs (`--with-cli codex,dsh`) or the Feishu SDK (`--with-feishu`). `npm run doctor` is a read-only preflight that checks Node, the native SQLite module, the web build, the data directory, the pinned Hub and the `codex`, `grok` and `dsh` CLIs; it never prints secrets. For the AI backend set `PATRICK_MODEL_BASE_URL`, `PATRICK_MODEL_ID` and `PATRICK_MODEL_TOKEN` for a direct HTTP model, or leave them unset to use a logged-in `codex`, `grok` or `dsh` CLI (`PATRICK_BACKEND` picks one). Deliver pull requests with a GitHub personal access token entered in Settings (`GITHUB_TOKEN` is the fallback). Feishu is optional via `FEISHU_APP_ID` and `FEISHU_APP_SECRET`. `npm run backup:local` snapshots the local databases and `npm run install:launchagent` prints a user-level macOS LaunchAgent. See the [local quick start](docs/operations/local-quickstart.md) for every variable.

### Run the source demo

The development demo uses sample data and requires Node.js 26.13.0 and npm 11 or later. Run these commands at the root of a local checkout.

```sh
npm ci
npm run dev:demo -w @patrick/web
```

Open the local address printed by Vite. Choose **Ongoing** to see sample work and **Settings → Preferences** to switch languages. Demo mode uses sample data and runs without the service or connected providers.

Run the local code checks from the same directory.

```sh
npm run lint
npm run typecheck
npm run test:unit
```

## Repository map

| Path | Contents |
| --- | --- |
| [apps/web](apps/web/) | React workbench, bilingual demo, and web client |
| [apps/service](apps/service/) | Service application, routes, and runtime composition interfaces |
| [packages/contracts](packages/contracts/) | Shared request, response, resource, and event schemas |
| [packages/domain](packages/domain/) | Work, decisions, delegation, evidence, and standards logic |
| [packages/storage](packages/storage/) | SQLite migrations, persistence, blob storage, and read models |
| [packages/integrations](packages/integrations/) | Source collection, Vault, and external service adapters |
| [packages/executor](packages/executor/) | Shared executor contract, backend adapters, and run supervision |
| [packages/host](packages/host/) | Host diagnostics, credentials, and operational boundaries |
| [docs/designs](docs/designs/) | Product and technical designs, prototypes, and Figma delivery index |

## This version does not

- Delivery ends at a verified proposal PR. Merging it, deploying the work product, and L3 multi-step delegation are outside this version. [Technical design v2.1](docs/designs/PAtrick技术设计-v2.md)
- Re-pairing and rotating the credential of an existing Feishu connection both go through an authorized change: the new secret is staged by the secure credential endpoint, and the change drains the active connection and clears the old binding before it applies.
- T10 verified the native Feishu round trip on a live connection, including a race between Web and Feishu answers and draining on disable. Feishu acceptance on the signed Mac installation and the full T25 work routes, including real GitHub PR delivery, are pending. [Feishu evidence](docs/operations/feishu-setup-report.md) · [Implementation plan §9.1](docs/plans/PAtrick技术实现计划.md#91-实施状态与发布证据)
- T21 passed a VPN check on the registered Mac for its recorded targets and observation time. [Network evidence](docs/operations/network-report.md)
- Native host acceptance for Codex CLI, Grok Build, and DSH under the intended Mac execution identities is pending. PAtrick runs directly on the host without Docker, Lima, or any VM runtime.
- Synthetic Vault rehearsals covered desktop and separate service accounts. The installed service still needs acceptance for the desktop round trip, background collection after the editor exits and the Mac reboots, and preservation during upgrade and uninstall. [Vault evidence](docs/operations/obsidian-install-report.md)
- Pilot quality and maintenance timing require observed, authorized work. Local tests and design examples cover implementation cases. [Pilot maintenance and release criteria](docs/operations/维护手册.md)

## License

PAtrick is licensed under the [MIT License](LICENSE).
