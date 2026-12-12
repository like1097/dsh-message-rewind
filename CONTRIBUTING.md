# Contributing

Thanks for taking a look. This plugin is deliberately small: plain JavaScript, no dependencies, no build step. You can read the whole feature in one sitting.

## Before you open an issue

- Check [`docs/troubleshooting.md`](docs/troubleshooting.md) — most "the icons are missing" reports are a bundle that is not selected in the profile, or a page that was not refreshed.
- Include the DSH version (`dsh --version`), the plugin version (`package.json`), the profile name, and any `[message-rewind]` lines from the browser console.
- If the message row itself looks wrong, say whether the bubble is wrong or only the action row.

## Reporting a bug

A useful report contains:

1. **What you did** — which prompt, which icon, was the turn finished or still running.
2. **What you expected.**
3. **What happened** — a screenshot plus the console output.
4. **Whether it reproduces** on a fresh session with a short prompt.

Do not paste session logs wholesale; they contain your conversation. Extract only the event types and seqs around the turn (`turn/start`, `agent/inbox/spliced`, `user/message`).

## Development

There is no build. The plugin is two files:

| File | Role |
|---|---|
| `index.js` | Host half — an empty `apply()`. Everything lives in the browser half. |
| `client.js` | Browser half — the `user` Chat node renderer, cut location, fork, draft refill. |

Syntax check:

```bash
node --check client.js && node --check index.js
```

Install a working copy into a throwaway profile, then edit `client.js` in place and refresh the page:

```bash
dsh plugin --profile <dev-profile> add "$(pwd)"
```

If you link the package by hand instead, the profile resolves your working tree directly, so edits are live after a page refresh.

### What to keep true

Two invariants make the feature correct; please do not trade them for convenience:

1. **The cut never lands on an inbox enqueue.** Otherwise the child inherits a pending copy of the prompt it was supposed to remove, and its driver sends it.
2. **The prefix never carries pending inbox work.** Opening a child session resumes its driver, which starts a turn whenever the inbox has pending items.

See [`docs/architecture.md`](docs/architecture.md) for the event ordering behind both.

Other house rules:

- The session log is append-only. Never propose rewriting it, and never add a new event type for UI state.
- Do not hide rows with DOM writes or patch Host methods; use the Host's own primitives.
- The user message row must never blank. Treat every host prop as optional and degrade.
- Use theme tokens (`--dsw-alias-*`, `--dsh-*`) rather than literal colours, and match host measurements for anything that sits beside host controls.
- All user-visible text goes through the locale dictionaries (`locale/*.json` for plugin metadata, the inlined `zh`/`en` maps in `client.js` for UI strings).

### Pull requests

- One concern per PR, with the reasoning in the description.
- Say which DSH version you tested against and how you tested it (a real rewind, not only a syntax check).
- Update [`CHANGELOG.md`](CHANGELOG.md) under `Unreleased`.
- If behaviour changes, update `README.md`, `README.zh-CN.md` and the relevant doc together.

## Scope

In scope: rewinding and editing sent prompts, the row UI, the cut rules, i18n, and documentation.

Out of scope by design: undoing tool side effects, reconstructing attachments in the composer, and anything that requires patching Host internals.

## License

By contributing you agree your work is released under the [MIT License](LICENSE).
