# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
