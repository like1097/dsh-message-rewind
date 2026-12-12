# Architecture

How a rewind works without rewriting the append-only log, and why the two halves are split the way they are.

## The constraint

The session log is append-only and is the only source of truth: resume, fork, replay and the model history all derive from it. Anything that edits history breaks that contract.

Two facts shape the whole design:

1. `Session.deriveMessages()` derives the model input from the **surface** — the fold of surface events (`user/message`, `assistant/message`, `tool/result`, `system/message`, `developer/message`) after applying every `surfaceOp`. A replacement collapses a range of surface nodes into one new node.
2. The Chat transcript is assembled from **append-origin** events. Replacement copies are model-only on purpose, and the built-in definitions skip them, so a replacement alone never removes a row.

So a rewind needs two independent moves: rewind the surface, and hide the rows.

## The flow

```
user presses ↶ on prompt P (user/message, seq 41)
        │
        ├─ Host: quiesce the session
        │     cancel a running turn, wait for idle
        │     refuse when the inbox still holds drafts (cancel would clear them)
        │
        ├─ Host: resolve the span on the live surface
        │     startSeq = the surface node carrying P   (refuse when P is not one)
        │     endSeq   = the last current surface node
        │     sourceEventSeqs = every surface node in that span
        │
        ├─ Host: append ONE empty system message
        │     surfaceOp: { op: 'replace', startSeq, endSeq }
        │     content: [] → deriveEventMessage() returns null → no model message
        │
        └─ Client: claim the same range away from the Chat target
              an exclusive Conversation Definition matches the shadowed events by
              object identity and returns { exclusive: true }
              the registry change rebuilds every binding, so the rows disappear
              then the text goes back through the composer's own draft API
```

Nothing is forked. The session id, the sidebar row, the transcript window and the composer binding all stay the same object.

## Why the replacement is legal

The surface contract is strict, and each rule maps onto this design:

| Rule | How it is satisfied |
|---|---|
| `startSeq` / `endSeq` must reference earlier events | The marker is the newest event. |
| Both endpoints must be **current** surface nodes | They are read from `session.surface.nodes` at the same instant. A prompt already shadowed by a compaction or an earlier rewind is not in that list, so the rewind refuses instead of guessing. |
| `sourceEventSeqs` must cite **every** shadowed node | The span is sliced from the node list, so the citation is exact by construction. |
| A replacement over surface node 0 must be a system/message over exactly that node | The prompt is never node 0; the case is refused anyway. |
| A replacement must not derive a message it does not mean | `content: []` derives `null`, so the prefix is all that remains. |

The payload itself is a normal system message — `{ message: { id, role: 'system', source: { kind: 'system-prompt' }, content: [] } }` — which is why the validator accepts it while `deriveMessages()` skips it.

## Why the mask is by identity, not by seq

`Definition.match(event)` receives the event only — no session id, no binding. A `seq >= cut` test would therefore hide rows in **every** session with events in that range, because every session starts at seq 0.

The only session-safe key is the event object itself: the assembler hands `match` the inner `SessionEventLike`, and a `WeakSet` of the target binding's inner events answers exactly that question.

Two consequences:

- **The mask must be rebuilt after a window change.** A replacement or resync creates fresh objects, so the set is recollected on every `eventSource` notification; the comparison checks *every* covered object, because a replace can keep the count and both ends while swapping the interior. A stale set would silently unmask.
- **The roster change is what hides rows.** A null view cannot withdraw an already materialized node incrementally. Registering (or re-registering) the Definition rebuilds every binding, which is why the mask is installed once per rewind and not on every render.

The masked range is `[cutSeq, markerSeq - 1]` — **not** the surface's `endSeq`. Terminal rows that are not surface nodes (a turn error, for instance) sit after the last surface node and would otherwise stay visible. Masks are keyed by `(sessionId, markerId)` because fork seeds keep the same message ids, so a marker inherited by another session must neither hide this session's rows nor be skipped as a duplicate.

## Why the Host owns the append

The browser cannot append a surface event: the surface is Host state, persisted under a write lease. The client therefore POSTs `{ sessionId, seq }` to `/api/message-rewind/rewind`, and the Host resolves the session from its own store, quiesces it, and appends.

The split also keeps the dangerous part small: the Host half only reads `session.surface.nodes` and calls `session.append` with a payload whose shape is fixed.

## Refusals and their reasons

| Code | Meaning |
|---|---|
| `queued` | The inbox still holds drafts; a cancel would silently drop them. |
| `cancel-failed` | The running turn refused to stop. |
| `not-on-surface` | The prompt is no longer a current surface node (compacted, or covered by an earlier rewind). |
| `system-head` | The prompt is surface node 0, which only a one-node system rewrite may touch. |
| `no-tail` | The surface ends before the prompt, which cannot happen for a rendered row. |
| `append-rejected` | The session validator rejected the replacement; the message text is returned for diagnosis. |
| `session-unknown` | No live session with that id. |

## Limits

- **The physical log still contains the old events.** Audit views, search and export see them. Only the model surface and the Chat projection change.
- **A prompt shadowed by a compaction cannot be rewound.** The pre-compaction prefix is not reconstructable through `surfaceOp`.
- **One rewind hides the tail for good.** Rows after the cut are masked, so they cannot be clicked again; earlier prompts stay rewindable.
- **Tool side effects are not undone.** Files a tool wrote stay written.
- **Media prompts are refused.** Draft initialization accepts text only; a rewind would silently turn an image prompt into a text prompt.

## What the plugin does not do

- It does not hide DOM rows or patch Host methods.
- It does not rewrite, truncate or delete session files.
- It does not fork, and it never opens a second session.
