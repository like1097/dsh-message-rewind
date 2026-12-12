/**
 * Message Rewind — Host half.
 *
 * The browser half owns the message row, the icon buttons and the transcript
 * mask. This half owns the one thing the browser cannot do: append the surface
 * replacement that removes a prompt and everything after it from the model's
 * history, inside the same session.
 *
 * Why it has to live here: a replacement rewinds `deriveMessages()` but stays
 * model-only by contract, and the Chat transcript is assembled from append-origin
 * events. The client hides the affected rows with an exclusive Conversation
 * Definition; this endpoint makes the model side true.
 */
const REWIND_PATH = '/api/message-rewind/rewind';

/** Session ids are opaque, but never let a path-ish or empty id through. */
const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,200}$/;

/** How long a cancelled turn may take to settle before the rewind proceeds. */
const IDLE_WAIT_MS = 8000;

/** Poll interval while waiting for the cancelled turn to leave `running`. */
const IDLE_POLL_MS = 100;

/** Build one JSON response for the shared Fetch bridge. */
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/** Reject with the code the client maps to a localized message. */
function fail(code, message, status = 409) {
  return json({ ok: false, error: { code, message } }, status);
}

/** Resolve the live Session for one id, or undefined when it is not attached. */
function liveSession(ctx, sessionId) {
  let store;
  try {
    store = ctx.get('sessions');
  } catch (error) {
    store = undefined;
  }
  if (store === undefined || store === null) {
    try {
      store = ctx.sessions;
    } catch (error) {
      store = undefined;
    }
  }
  if (store === undefined || store === null || typeof store.get !== 'function') return undefined;
  return store.get(sessionId);
}

/** Read the live inbox of a session's agent, if one is attached. */
function liveAgent(ctx, sessionId) {
  let agents;
  try {
    agents = ctx.get('agents');
  } catch (error) {
    agents = undefined;
  }
  if (agents === undefined || agents === null || typeof agents.get !== 'function') return undefined;
  return agents.get(sessionId);
}

/**
 * Let the session settle before its log is extended.
 *
 * A running turn would otherwise interleave with the replacement: its step
 * events land after the marker and would be hidden by it. Cancelling clears the
 * inbox, so a queue that holds anything at all is refused instead — silently
 * dropping an unrelated queued prompt is worse than refusing.
 */
async function quiesce(ctx, session) {
  const agent = liveAgent(ctx, session.id);
  if (agent === undefined || agent === null) return { ok: true };

  const pending = agent.inbox !== undefined && agent.inbox !== null && agent.inbox.hasPending === true;
  if (pending) return { ok: false, code: 'queued' };

  if (agent.status !== 'running') return { ok: true };

  try {
    agent.cancel({ kind: 'user' });
  } catch (error) {
    return { ok: false, code: 'cancel-failed', detail: String(error?.message ?? error) };
  }

  if (typeof agent.whenIdle === 'function') {
    await Promise.race([
      Promise.resolve(agent.whenIdle()).catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, IDLE_WAIT_MS)),
    ]);
  }
  // The replacement must land after the turn's last event; anything the cancelled
  // turn still appends would otherwise sit *after* the marker and survive it.
  const deadline = Date.now() + IDLE_WAIT_MS;
  while (agent.status === 'running' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, IDLE_POLL_MS));
  }
  if (agent.status === 'running') return { ok: false, code: 'cancel-failed', detail: 'turn did not settle' };

  // A prompt queued during the waits would survive the replacement and run after it.
  const queuedNow = agent.inbox !== undefined && agent.inbox !== null && agent.inbox.hasPending === true;
  if (queuedNow) return { ok: false, code: 'queued' };
  return { ok: true };
}

/**
 * Replace the prompt and everything after it on the model surface with one empty
 * system message.
 *
 * `deriveEventMessage` returns null for a message with empty content, so the
 * replacement contributes no model message at all: the next request derives from
 * the prefix alone. `sourceEventSeqs` must cite every shadowed surface node, and
 * both endpoints must still be current surface nodes.
 */
function replaceTail(session, seq) {
  const nodes = session.surface === undefined || session.surface === null ? undefined : session.surface.nodes;
  if (nodes === undefined || nodes === null) return { ok: false, code: 'no-surface' };

  const list = Array.from(nodes);
  const index = list.indexOf(seq);
  if (index === -1) return { ok: false, code: 'not-on-surface' };
  if (index === 0) return { ok: false, code: 'system-head' };

  // Only a human prompt may be recalled: the client renders buttons on nothing else,
  // and a stray seq must not be able to cut the conversation at a tool result.
  const target = session.log.find((entry) => entry.seq === seq);
  if (target === undefined || target.type !== 'user/message') return { ok: false, code: 'not-a-prompt' };
  const origin = target.data?.source;
  if (origin === null || typeof origin !== 'object' || origin.kind !== 'user') return { ok: false, code: 'not-a-prompt' };

  const endSeq = list[list.length - 1];
  const shadowed = list.slice(index);
  if (shadowed.length === 0 || shadowed[shadowed.length - 1] !== endSeq) return { ok: false, code: 'no-tail' };

  let event;
  try {
    event = session.append(
      'system/message',
      {
        message: {
          // The id is the durable record the client reads back after a reload: it
          // encodes the cut, and the client derives the visible tail as `seq - 1`.
          id: 'message-rewind:' + seq + ':' + Date.now().toString(36),
          role: 'system',
          source: { kind: 'system-prompt' },
          // Empty content is the whole point: it derives no model message.
          content: [],
        },
      },
      {
        surfaceOp: { op: 'replace', startSeq: seq, endSeq },
        sourceEventSeqs: shadowed,
      },
    );
  } catch (error) {
    return { ok: false, code: 'append-rejected', detail: String(error?.message ?? error) };
  }

  return {
    ok: true,
    cutSeq: seq,
    endSeq,
    markerSeq: event.seq,
    markerId: event.data.message.id,
  };
}

/**
 * Rewind one session in place.
 *
 * @param ctx - the plugin's Host context.
 * @param request - the buffered POST body.
 * @returns what was replaced, or a typed refusal.
 */
async function handleRewind(ctx, request) {
  let body;
  try {
    body = await request.json();
  } catch (error) {
    return fail('body-invalid', 'request body is not JSON', 400);
  }
  const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
  const seq = body?.seq;
  if (!SAFE_SESSION_ID.test(sessionId)) return fail('session-invalid', 'sessionId must be a safe id', 400);
  if (!Number.isSafeInteger(seq) || seq < 0) return fail('seq-invalid', 'seq must be a non-negative safe integer', 400);

  const session = liveSession(ctx, sessionId);
  if (session === undefined) return fail('session-unknown', 'no live session with that id', 404);

  const quiesced = await quiesce(ctx, session);
  if (!quiesced.ok) return fail(quiesced.code, quiesced.detail ?? quiesced.code);

  const result = replaceTail(session, seq);
  if (!result.ok) return fail(result.code, result.detail ?? result.code);

  return json({
    ok: true,
    sessionId,
    cutSeq: result.cutSeq,
    endSeq: result.endSeq,
    markerSeq: result.markerSeq,
    markerId: result.markerId,
  });
}

/**
 * Host entry: serve the rewind endpoint.
 *
 * @param ctx - owning Cordis context.
 */
export function apply(ctx) {
  ctx.inject(['connection'], (connectionCtx) => {
    const bridge = connectionCtx.connection?.fetch;
    if (bridge === undefined || bridge === null || typeof bridge.register !== 'function') return;
    connectionCtx.effect(
      () =>
        bridge.register({
          path: REWIND_PATH,
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            try {
              return await handleRewind(ctx, request);
            } catch (error) {
              ctx.logger?.warn?.(`[message-rewind] rewind failed: ${String(error?.message ?? error)}`);
              return fail('internal', String(error?.message ?? error), 500);
            }
          },
        }),
      'message-rewind: rewind endpoint',
    );
  });
}
