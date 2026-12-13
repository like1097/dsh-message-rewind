# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.3] — 2026-12-13

### Fixed

- **Every recall was rejected with `system/message turn must be a non-negative safe integer`.** The replacement marker is a `system/message`, and format v4 validates `turn` and `step` on every one of them as non-negative safe integers — both are required, not optional. The Host appended the marker without either field, so the append threw before anything reached the log: no surface replacement landed, nothing was recalled, and the raw validation error surfaced to the user instead of a typed refusal. The Host now derives the pair from the session's own log — the last `turn/start` turn and the last step the session recorded, with `0` as the floor for a session that has not opened a turn yet. v4 does not tie this row to an open turn, so the pair from the turn that just closed is the correct one.

## [1.1.2] — 2026-12-13

### Fixed

- The endpoint accepted any surface node seq, so a stray request could cut the conversation at a tool result or an assistant step. It now requires a user-authored `user/message` and refuses with `not-a-prompt` otherwise.

## [1.1.1] — 2026-12-13

Fixes from an adversarial review of 1.1.0.

### Fixed

- **Quiescence failed open.** A timeout or a rejected `whenIdle()` still permitted the replacement, and a prompt queued during the waits survived it. The Host now polls the turn until it leaves `running`, refuses when it did not settle, and re-checks the inbox before appending.
- **Restored masks did not track the window.** Masks rebuilt from durable markers were created without an `eventSource` subscription, and change detection compared only the count and the two ends — a replace that swaps interior events kept the mask stale. Every covered object is now compared, and restored masks go through the same subscribed creation path.
- **The mask stopped at the surface tail.** Terminal non-surface rows (a turn error, for example) sit after the last surface node, so the mask now covers `[cut, markerSeq - 1]`.
- **Marker ids collided across sessions.** Masks are keyed by `(sessionId, markerId)`; a fork seed inheriting the same marker id no longer suppresses the other session's mask. The Host now returns the marker id it computed.

## [1.1.0] — 2026-12-13

**Rewind happens in the same session.** 1.0.0 forked a child session at the cut, which added a sidebar row and a new session id every time. That is gone.

### Changed

- The rewind is now an in-place surface replacement: the Host appends one empty `system/message` whose `surfaceOp` collapses the prompt and its tail into a node that derives no model message. The session id, the sidebar row and the composer binding never change.
- The transcript hides the same range with an exclusive Conversation Definition scoped by **event object identity**, because `match(event)` receives no session id and a `seq >= cut` test would hide rows in every session.
- The mask is recollected and re-registered whenever the binding's event window is replaced, so a resync cannot silently unmask the rows.
- `sessions.fork`, `uiWorkspace.openSession` and the parent-title suffix were removed.

### Added

- Host half (`index.js`): a `/api/message-rewind/rewind` POST route that quiesces the session, resolves the span from `session.surface.nodes`, appends the replacement, and returns typed refusals (`queued`, `not-on-surface`, `system-head`, `append-rejected`, …).
- The client maps each refusal onto a localized message and falls back to a clear error when the Host half is missing.

### Verified

- Replayed 565 real prompts from 48 session logs through a simulator of the surface fold and `deriveEventMessage`: **352** replacements satisfy every surface rule and remove the prompt and its tail from the derived messages; **0** failures. The remaining 213 are prompts already shadowed by a compaction or an earlier replacement, which the plugin refuses by design.

### Known limits

- Media prompts are refused rather than degraded.
- Queued drafts block the rewind (a cancel would clear them).
- A compacted prompt cannot be rewound.
- The durable log still contains the old events; audit, search and export still see them.

## [1.0.0] — 2026-12-13

First public release. Verified against DSH `0.2.1-rc.2`.

### Added

- **Recall** (`↶`) — rolls the conversation back to just before a prompt and puts its text back into the composer, unsent.
- **Edit** (`✎`) — the same rewind, with an inline editor under the message so the replacement text can be rewritten before it lands in the composer.
- Controls on the user message row itself: the plugin occupies the keyed Chat node renderer `conversation.chat.node` → `user` at `priority: -1`, and delegates the bubble to the host `conversation.chat.user.content` Factory so text, `@`-reference chips, images and attachments keep host rendering.
- Host-native rewind: `sessions.fork({ atSeq })` at the cut, `uiWorkspace.openSession(childId)`, then `conversation.input.requestDraftInitialization`.
- Inbox guards at the cut: exact `source.rpcId` matching for a still-pending copy of the prompt, plus a full queue fold when the loaded window is the complete log.
- Parent title marker (` (rewound)`) so the forked pair stays distinguishable in the sidebar.
- Localized strings for English and Simplified Chinese.

### Fixed during review

Issues found by an independent static review before publication:

- The row read `node.seq`, which does not exist on a Chat node; the anchor is `anchorSeq` (falling back to `data.seq`).
- The cut originally landed on the prompt's own inbox enqueue, so the child inherited the original prompt as pending work.
- Draft initialization was fire-and-forget; the rewind reported success without verifying the text landed.
- Media prompts were silently reduced to text-only prompts.
- The editor accepted edits after the submitted text had been captured.
- Two message rows could fork the same session concurrently.
- Overlapping clipboard writes could orphan the "copied" timer.
- Timers and post-await state writes outlived unmount.
- The hover rule and action gap did not match the host.

### Known limits

- Media prompts are refused rather than degraded.
- Rewinds are refused when the cut would carry queued inbox work.
- The oldest loaded turn of a long session may refuse when the history window is partial.
- `@`-reference spans are not reconstructed in the composer.
- Tool side effects are not undone.

[Unreleased]: https://github.com/like1097/dsh-message-rewind/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/like1097/dsh-message-rewind/releases/tag/v1.0.0
