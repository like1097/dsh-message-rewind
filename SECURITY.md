# Security Policy

## What this plugin can do

`dsh-message-rewind` is a **browser-half-only** DSH plugin. Its Host half (`index.js`) is an empty `apply()`: it registers no service, no event listener, no tool, and no route.

At runtime the browser half:

| Capability | Detail |
|---|---|
| Reads | The event window of the session you already have open, through the public `SessionBinding.eventSource` snapshot |
| Calls | `sessions.fork`, `uiWorkspace.openSession`, `conversation.input.requestDraftInitialization`, `remote.session.rename` — all public client APIs |
| Writes | One `<style>` element into `document.head`, removed on unload; the clipboard, only when a draft write has failed twice |
| Network | None. No `fetch`, no `XMLHttpRequest`, no WebSocket, no telemetry endpoint |
| Storage | None. No cookies, no `localStorage`, no `sessionStorage` |
| Host process | Nothing. No file access, no shell, no process spawn |

It does not patch Host methods, does not hide rows with DOM writes, and does not append event types of its own. The only durable change it makes to a session is one `session/title` event from the sidebar rename.

## Data handling

Conversation content stays where it already is. The plugin reads message text from the loaded event window to (a) prefill the inline editor and (b) put the text back into the composer. Nothing is copied out of the page except the clipboard fallback described above, which happens only after a 21-second failure and writes the recalled text to your own clipboard.

## Trust boundary

The plugin runs inside the DSH Web page with the same origin as the client. Like any DSH plugin, installing one grants it the client's capabilities. Review `client.js` before installing a fork of this project — that is why it ships as dependency-free plain JavaScript with no build step.

## Reporting a vulnerability

Please open a private security advisory on GitHub (Security → Advisories → *Report a vulnerability*) rather than a public issue.

Include:

- the plugin version and the DSH version,
- what the plugin can do that it should not,
- a minimal reproduction if you have one.

Expect an initial response within a few days. Once a fix is released, the advisory will be published with credit unless you prefer otherwise.

## Supported versions

Fixes land on the latest release. The plugin targets DSH `0.2.1-rc.2` and newer; see the compatibility table in the README.
