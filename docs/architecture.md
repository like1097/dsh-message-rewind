# Architecture

How a rewind is expressed without rewriting the session log, and why the two cut invariants are load-bearing.

## The constraint

DSH's session log is append-only and is the only source of truth: resume, fork and replay all derive from it. Anything that edits history breaks that contract. So "take back a message" cannot mean "remove an event".

What it *can* mean is: **build the session that would have existed if the prompt had never been sent.** That is exactly what `sessions.fork` does.

## The flow

```
locate cut  →  fork at cut  →  open the child  →  put the text back
```

### 1. Locate the cut

A prompt is a `user/message` event at some seq. The turn that owns it started earlier, at a `turn/start` event. Cutting anywhere inside the turn leaves a half turn, so the cut is derived from the turn boundary:

```text
turnStart = max { turn/start.seq | turn/start.seq <= prompt.seq }
cut       = turnStart - 1
```

`atSeq` is an **inclusive** boundary, so `turnStart - 1` is the last event of the *previous* turn. The child therefore ends on a closed turn, and the host adds no synthetic closers.

If the client's loaded window starts at or after `turnStart`, the plugin cannot answer and says so rather than guessing.

### 2. Invariant A — the cut must not land on an inbox enqueue

The loop records `turn/start` **before** it records the step's messages, and the prompt itself enters the inbox as an `agent/inbox/spliced` event carrying `inserted` just before that. Observed order:

```text
199  agent/inbox/spliced  { target: "next-turn", inserted: [ <the prompt> ] }   ← enqueue
200  turn/start           { turn: 2 }
201  agent/inbox/spliced  { target: "next-turn", removedCount: 1, inserted: [] } ← claim
203  user/message         { content: [...] }
```

A cut at `turnStart - 1` therefore lands on **199** — the enqueue. The child would inherit one *pending* copy of the original prompt, and its driver would run that text before anything the user typed next. The rewind would re-send the message it was supposed to remove.

So the cut walks back over consecutive enqueues:

```text
while event(cut) is agent/inbox/spliced with non-empty inserted:
    cut -= 1
```

On the example above the cut becomes **198** (`turn/end` of turn 1): a closed turn, an empty inbox.

### 3. Invariant B — the prefix must not carry pending inbox work

Walking back over *adjacent* enqueues is not enough. A prompt queued while the previous turn was still running enqueues **inside** that turn, far from `turn/start`:

```text
3072  agent/inbox/spliced  { inserted: [ <the prompt> ] }   ← queued mid-turn
 ...  turn/end
3113  <the cut the walk-back produces>
3115  agent/inbox/spliced  { removedCount: 1 }              ← claim, excluded by the cut
3117  user/message
```

The child now opens with one pending item. Opening a session resumes its driver, and the driver runs a turn whenever the inbox has pending work — so the rewound conversation would immediately send the original prompt. This is a real ordering the host permits, not a theoretical one.

`inboxAtCut()` guards it with two checks:

**Exact match (always).** Scan every `agent/inbox/spliced` at or before the cut and compare its `inserted` items against this prompt's `source.rpcId`. The rpc id identifies the send, so a repeated prompt is never confused with a still-queued copy of itself. Text comparison is used only when the prompt has no rpc id. A hit means the prefix still holds this send → refuse.

**Full fold (only on a complete window).** When the loaded window is the whole log (`hasMore === false`), replay the splices from a true empty baseline using `start` / `removedCount` / `inserted`, and refuse if anything is left in `next-turn` or `next-step`. On a partial window the baseline is wrong, so the fold is skipped rather than trusted; a cut within three events of the window start is refused because an enqueue could be hiding just below it.

Offline replay over 522 real turns: 29 refused by the rpc-id check (including the mid-turn queue case above), 0 turns where the prompt itself landed inside the prefix.

### 4. Fork, open, refill

```js
const childId = await ctx.sessions.fork({ sessionId, atSeq: cut });
ctx.uiWorkspace.openSession(childId);
await fillComposer(ctx, childId, text);   // conversation.input.requestDraftInitialization
```

The child gets the transcript **and** the model history of everything before the prompt, and nothing after it. `deriveMessages()` on the child therefore never sees the removed turn.

`requestDraftInitialization(binding, { prompt, clearPreviousDraft: true })` is the same entry point a "new session with a prepared prompt" uses, so the editor, the input store and draft persistence all stay host-owned. It is awaited: 6 s, then a second 15 s window, then a clipboard fallback plus `console.error`. The plugin never reports success for a rewind whose text never landed.

### 5. The parent

The parent session is untouched except for one `session/title` event: its title gains a ` (rewound)` suffix so the sidebar does not show two identical entries. Renaming it back is a normal rename; archiving it is a normal archive.

## Rendering

DSH has no action seat for user messages, so the plugin occupies the keyed Chat node renderer:

```js
ctx.slots.register({
  name: 'conversation.chat.node',
  key: 'user',
  priority: -1,          // lower wins; the shipped occupant reports active: false
  locale: NS,
  inject: () => ({ ctx }),
}, UserMessageRewind);
```

Observed on the live client slot:

```text
{ registrant: "Kb", key: "user", priority: -1, active: true  }   ← this plugin
{ registrant: "Kb", key: "user", priority:  0, active: false }   ← shipped renderer
```

Only the **row wrapper and the action row** are rebuilt. The bubble is still host-rendered:

```js
renderFactorySlot('conversation.chat.user.content', {
  content: prepared,   // { text, attachments, extraBlocks, referenceLabels? }
  loadImage, facts, interactive: true,
})
```

`prepared` mirrors the host's own `contentParts()` split (text blocks joined, `image`/`file` blocks as attachments, everything else as extra blocks), so the host Factory renders exactly what it always rendered.

Styling copies the host's measurements — 28 px action buttons, 8 px gap, 15 px icons, and the host's reveal rule (an input row hides its actions once a later input row exists, `user` or `steering`). Tokens only; no host class names are reused.

### Failure posture

The row must never blank, so every host shape is treated as optional:

| Missing | Behaviour |
|---|---|
| `renderFactorySlot` | plain-text bubble fallback |
| `node.anchorSeq` / `data.seq` | no controls, message still renders |
| `data.source.kind !== 'user'` | no controls (steering and injected context keep the shipped renderer) |
| `ctx` | no controls |

## What the plugin does not do

- It does not hide DOM rows.
- It does not patch `deriveMessages` or any Host method.
- It does not append event types of its own.
- It does not undo tool side effects: files a tool wrote stay written.
- It does not reconstruct attachments or `@`-reference spans in the composer; media prompts are refused instead of degraded.
