# In-session rewind (same session id)

Status: **implemented in 1.1.0.** This document records why 1.0.0 forked, what the platform actually supports for an in-place rewind, and the exact sequence the shipped code follows. The mechanics live in [`architecture.md`](architecture.md); this file is the decision record.

## Why 1.0.0 forked

The session log is append-only and is the only source of truth: "events are contiguous from seq 0 and never rewritten" (`dsh-session-persistence`). The transcript is assembled from **append-origin** events; a `surfaceOp: {op:'replace'}` copy is model-only on purpose, so a landed replacement rewords the next request but leaves the human transcript intact. That is why compaction shows a `compaction` row instead of erasing rows.

Forking a child at the cut was therefore the only way to make the transcript shorter. It also created a new session id, which the user rejects.

## What the platform does support

Two independent primitives, both append-only:

1. **Model history** — `Session.append('system/message', data, { surfaceOp: { op: 'replace', startSeq, endSeq }, sourceEventSeqs })`. A replacement rebuilds `deriveMessages()` from the new surface, and an **empty** system message derives no model message at all. A replacement must cite every surface node it shadows in `sourceEventSeqs`, its `startSeq` must be a current surface node, and it cannot begin at surface node 0 (that is the system prompt).

2. **Transcript rows** — `ctx.uiConversation.events.register({ ..., target: 'chat', match })` where `match` returns `{ exclusive: true }`. An exclusive claim removes the event from every other Definition of that target and from the fallback, so the event produces no Chat node. A registry change rebuilds every binding, which is required: a null view cannot withdraw an already materialized node incrementally.

Neither primitive shortens the physical log. Together they make one session *behave* as if the tail never happened.

## Sequence

```text
1. Client resolves the target user/message: text, seq, source.rpcId.
2. Client POSTs { sessionId, seq } to /api/message-rewind/rewind (Host).
3. Host quiesces: cancel the running turn, await idle, fold the inbox and
   refuse if unrelated queued work would be lost.
4. Host resolves the surface span:
     startSeq = the surface node that carries the prompt
     endSeq   = the last current surface node
     sourceEventSeqs = every surface node in that span (required citation)
5. Host appends ONE tagged empty system message with the replacement op.
   Its own seq - 1 is the prior log tail; its startSeq marks the cut.
6. Host returns { ok, markerSeq, cutSeq }.
7. Client rebuilds the session transcript:
     - collects the inner event objects of that binding with seq in (cut, marker]
     - registers an exclusive chat Definition whose match is membership in that
       set (event identity, NOT seq, because match() sees no session id)
     - the registry change rebuilds all bindings; the old rows are gone
8. Client refills the composer on the SAME binding and sends nothing.
```

## Invariants

- **No new session id.** `sessions.fork` and `uiWorkspace.openSession` are never called.
- **The prompt must not survive as pending inbox work.** The cut is before its enqueue, not merely before its `user/message`.
- **The next request derives from the pre-prompt history.** Empty replacement content derives no message, so the model sees exactly the prefix.
- **The mask is session-scoped by object identity.** `Definition.match(event)` receives no session id; a `seq >= cut` test would hide rows in every session with overlapping sequence numbers.
- **The mask is rebuilt after any window replacement or resync.** Replaced entries are new objects, so a stale `WeakSet` silently unmasks.
- **Events after the marker stay visible.** The mask bounds are `(cut, markerSeq]`, not `seq >= cut`.

## Hard limits

- **A prompt already shadowed by compaction cannot be rewound** in the current build. `surfaceOp.startSeq` must be a current surface node, so the span cannot be reconstructed from the pre-prompt prefix without a core change.
- **Nothing is erased.** The durable log, audit views, search and export still contain the old events. Only the transcript projection and the model surface change.
- **No undo of side effects.** Files a tool wrote stay written; a provider request already sent was sent.
- **Rebuilding the mask re-registers a Definition**, which rebuilds every binding. That is a full Conversation rebuild for all sessions, so it must happen once per rewind, not per render.

## Rejected alternatives

| Option | Why not |
|---|---|
| Raw JSONL truncate after disposing the Agent | Violates the append-only contract; the live writer owns a cross-process lease, an event cut is not a frame boundary, readers throw when the log shrinks below an observed prefix, and same-id projections outlive the shorter log. Would need a core persistence generation API with crash recovery. |
| Same-id re-create via `SessionStore.prepare` / `enter` | Rejects an id that is still in the store; after detach it rebuilds in memory but does not rewrite persistence; `create()` still throws while the old artifact exists. |
| `session.updateQueue` edit/remove | Only applies to a still-pending inbox item, not to a committed `user/message`. |
| Fork + hide the parent in the sidebar | Still a new session id; cosmetically closer but fails the requirement. |
