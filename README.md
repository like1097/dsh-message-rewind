# Message Rewind for DSH

> Edit or recall a message you already sent — and roll the conversation back to just before it.

`dsh-message-rewind` is a [DeepSeek Harness](https://github.com/deepseek-ai) plugin that adds the one conversation control DSH does not ship: the ability to take back a prompt. Every user message gets two icon buttons. Press one and the session rewinds to the moment before that prompt, with the text back in the composer, editable and unsent.

```
 ┌──────────────────────────────────────────────┐
 │                    怎么让这个脚本在 Mac 上跑起来 │
 │                                    12:04  ⧉ ✎ ↶│
 └──────────────────────────────────────────────┘
```

| Icon | Action | What happens |
|:--:|---|---|
| `↶` | **Recall** | The conversation rolls back to just before this prompt. Its text goes back into the composer, unsent. |
| `✎` | **Edit** | Same rewind, but you rewrite the text in an inline editor first; the edited version lands in the composer. |
| `⧉` | Copy | Copies the prompt text (the shipped affordance, preserved). |

Everything after that prompt — answers, tool calls, injected context — is gone from both the transcript and the model's history.

---

## Why this exists

A wrong prompt is expensive: every later turn was built on it, so fixing it by hand means deleting a session or living with a poisoned context. DSH's session log is append-only and is the only source of truth, so the plugin does not rewrite it. It uses the Host's own branch primitive instead.

## Install

Requires DSH **0.2.1-rc.2** or newer, and a profile you can add bundles to.

### From a clone (recommended)

```bash
git clone https://github.com/like1097/dsh-message-rewind.git
```

Then let DSH install it. Any of these works:

```bash
# 1. CLI
dsh plugin --profile <profile> add /absolute/path/to/dsh-message-rewind

# 2. Ask the agent in a DSH session
#    "install the bundle at /absolute/path/to/dsh-message-rewind"
#    (it calls plugin_manager install_bundle)

# 3. From the DSH plugin manager UI, add the local directory
```

Refresh the browser page once. The plugin activates immediately for every session in that profile and survives restarts.

### Manual install (when `pnpm install` cannot run)

If your profile has a dependency that no registry can resolve, `plugin_manager` fails before it reaches this package. Link it by hand:

```bash
# 1. make the package resolvable from the profile
#    Windows
mklink /J "%USERPROFILE%\.dsh\profiles\<profile>\node_modules\dsh-message-rewind" "<clone path>"
#    macOS / Linux
ln -s "<clone path>" ~/.dsh/profiles/<profile>/node_modules/dsh-message-rewind

# 2. register it as a bundle in profiles/<profile>/package.json
#    "dependencies":   { "dsh-message-rewind": "file:<clone path>" }
#    "dsh.profile.bundles": [ ..., "dsh-message-rewind" ]
```

Restart DSH once, then refresh the page.

### Verify

```bash
dsh --profile <profile> --dump-config | grep message-rewind
```

Or ask the agent to run `cordis_inspect_query` on `Config.listConfigs` with `name = dsh-message-rewind`; the row `include:message-rewind` should be listed.

## Usage

1. Send a prompt as usual.
2. Hover the prompt. Its action row appears (the newest prompt's row stays visible).
3. Press `↶` to take it back, or `✎` to rewrite it.

**Recall** puts the original text in the composer and sends nothing.
**Edit** opens a small editor under the message. `Ctrl`/`Cmd`+`Enter` or **Rewind and fill** commits; `Esc` cancels. Either way the text lands in the composer, so you can adjust it there with the full composer (attachments, `@` references, history) before pressing Enter.

A rewind happens **in your current session**: the row, the session id and the composer all stay put. The durable log keeps the events, so nothing is destroyed — but the transcript and the model's history both continue from before the prompt.

## How it works

Rewinding happens **in place**: the same session, the same sidebar row, the same composer.

```text
user presses ↶ on prompt P (user/message, seq 41)
        │
        ├─ Host quiesces the session (cancel the running turn, wait for idle)
        ├─ Host resolves the span on the live model surface
        │     startSeq = the surface node carrying P
        │     endSeq   = the last current surface node
        ├─ Host appends ONE empty system message with
        │     surfaceOp: { op: 'replace', startSeq, endSeq }
        │     content: []  →  deriveEventMessage() returns null  →  the next
        │     request derives from the prefix alone
        │
        └─ Client claims the same range away from the Chat target with an
              exclusive Conversation Definition, so those rows produce no node,
              then hands the text back through the composer's own draft API
```

No `sessions.fork`, no second session id, no navigation. The durable log keeps every event — nothing is rewritten — but the transcript and the model's history both behave as if the prompt and its tail never happened.

Full design notes, including the surface contract and the identity-scoped mask: [`docs/architecture.md`](docs/architecture.md).


### The one seat it replaces

DSH exposes user-message actions nowhere, so the plugin takes over the keyed Chat node renderer `conversation.chat.node` → `user` with `priority: -1`. That is the slot system's own shadowing mechanism: one live occupant per key, lower priority wins, and the shipped renderer reports `active: false` instead of being called twice.

Only the **row wrapper and the action row** are rebuilt. The bubble itself is still the Host's `conversation.chat.user.content` Factory, reached through the renderer's `renderFactorySlot` prop, so text, `@`-reference chips, images, attachments and rich blocks keep rendering with host code.

## Compatibility

| DSH | Status |
|---|---|
| `0.2.1-rc.2` | Verified — slot shadowing, fork cut, draft initialization and the live registration were all checked against this build |
| older | Not tested; the keyed-slot `priority` rule and `requestDraftInitialization` may not exist |
| newer | Should keep working while `conversation.chat.node`, `sessions.fork`, `uiWorkspace.openSession` and `conversation.input.requestDraftInitialization` keep their shapes |

The plugin reads session events only through the public `SessionBinding.eventSource` window and calls no internal service. If a shape changes, the row degrades instead of throwing: a missing `renderFactorySlot` falls back to a plain text bubble, and an unknown node shape renders no controls.

## Known limits

- **Media prompts are refused.** Draft initialization takes text, so rewinding a prompt that carries images or files would silently turn it into a text-only prompt. The plugin refuses with a message instead.
- **Queued drafts block the rewind.** A rewind cancels a running turn, which clears the composer queue; the plugin refuses rather than silently dropping messages you have not sent.
- **A compacted prompt cannot be rewound.** The replacement has to start at a surface node that still exists; once a compaction has shadowed the prompt, the plugin says so instead of guessing.
- **Nothing is erased.** The durable log still holds every event, so audit, search and export still see them. Only the transcript projection and the model surface change.
- **Tool side effects are not undone.** Files a tool already wrote stay written.
- **`@`-reference chips degrade to plain text.** The composer draft is a string; reference spans are not reconstructed.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| No icons on any message | Plugin not active in this profile | `--dump-config` should list `message-rewind`; refresh the page |
| Icons missing on one message | That row is a steering message or injected context, not a prompt | Expected — only `source.kind === 'user'` rows get controls |
| "This prompt is not in the loaded history yet" | The row is older than the loaded window | Scroll up to load more history, then retry |
| "This prompt is no longer part of the current model history" | The range was already shadowed by a compaction or an earlier rewind | Rewind to an earlier prompt, or start a new one |
| "Drafts are waiting in the composer" | A rewind cancels the running turn, which clears the queue | Send or discard the drafts, then retry |
| "This prompt carries images or files" | Media prompt; the composer draft is text-only | Recall it by hand |
| "The Host half did not load" | The endpoint answered 404 | Restart DSH; confirm the package's `index.js` is installed |
| Rewound, but the composer stayed empty | The draft write never landed (21 s of retries) | The text was copied to the clipboard; paste it |

More detail: [`docs/troubleshooting.md`](docs/troubleshooting.md).

## Uninstall

```bash
plugin_manager set_bundle target=dsh-message-rewind enabled=false   # or:
dsh plugin --profile <profile> remove dsh-message-rewind
```

Nothing to clean up in session logs: the plugin writes no event types of its own. Unloading it returns the `user` cell to the shipped renderer.

## Security

The plugin has no network access, no telemetry and no Host half. It reads the session window you already have open, calls four public client APIs, and writes one localized stylesheet into the page. See [`SECURITY.md`](SECURITY.md).

## Contributing

Issues and pull requests are welcome — see [`CONTRIBUTING.md`](CONTRIBUTING.md). The plugin is deliberately dependency-free plain JavaScript so it can be read end to end in one sitting.

## License

[MIT](LICENSE)

---

[简体中文说明](README.zh-CN.md)
