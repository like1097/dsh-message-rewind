/**
 * Message Rewind — browser half.
 *
 * Two verbs on a prompt you already sent:
 *
 *   撤回 (arrow)  roll the conversation back to just before that prompt and put
 *                its text back into the composer — in the same session.
 *   编辑 (pen)   same rewind, but you rewrite the text in place first and the
 *                edited version lands in the composer.
 *
 * The rewind happens in place, on the session you are already in. The Host half
 * appends one empty `system/message` whose `surfaceOp` replaces the prompt and
 * everything after it on the model surface; empty content derives no model
 * message, so the next request sees exactly the prefix. This half then claims the
 * same range away from the Chat target with an exclusive Conversation Definition,
 * so those rows produce no node, and puts the text back through the composer's own
 * draft-initialization face.
 *
 * Nothing is rewritten: the durable log keeps every event, `sessions.fork` is not
 * called, and no second session appears. See `docs/in-place-rewind.md`.
 *
 * The controls live on the user message row itself. That seat is a keyed Chat
 * node renderer, so this package replaces the `user` renderer and rebuilds the
 * row wrapper: the bubble content is still produced by the host's own
 * `conversation.chat.user.content` Factory, so text, @-reference chips, images
 * and attachments keep rendering exactly as before.
 *
 * The session log is the only source of truth, so nothing here keeps its own
 * copy of message history: every lookup reads the live event window.
 */

window.__ModuleLoader__.load({
  id: 'dsh-message-rewind',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'message-rewind';

    const zh = {
      'action.edit': '编辑这条提问',
      'action.edit.hint': '回退到这条提问之前，改完再发',
      'action.recall': '撤回这条提问',
      'action.recall.hint': '回退到这条提问之前，原文回到输入框',
      'action.send': '回退并填入',
      'action.cancel': '取消',
      'action.copy': '复制',
      'action.copied': '已复制',
      'state.working': '回退中…',
      'error.noTurn': '这条提问在已加载的记录里找不到，先往上翻一页再试',
      'error.noBinding': '这个会话还没连上，稍后再试',
      'error.fork': '回退失败',
      'error.empty': '内容不能为空',
      'error.media': '这条提问带图片或附件，回退只能还原文字，先手动处理这条',
      'error.queued': '输入框里还有没发出去的消息，回退会取消在跑的这一轮并把它们清掉；先处理掉队列再试',
      'error.busy': '正在回退另一条消息，稍等一下',
      'error.notOnSurface': '这条提问已经不在当前模型历史里了（多半被压缩或先前的回退覆盖过），换一条再试',
      'error.append': '服务端拒绝了这次回退，先看日志再试',
      'error.endpoint': 'Host 那一半没加载起来（回退接口 404），重启 DSH 或检查这个包是否装全了',
      'error.draft': '会话已回退，但输入框没收下原文；文本已复制到剪贴板',
      'editor.label': '改写这条提问',
      'clock.md': '{m}月{d}日',
      'clock.ymd': '{y}年{m}月{d}日',
    };

    const en = {
      'action.edit': 'Edit this prompt',
      'action.edit.hint': 'Rewind to before this prompt, then change and resend it',
      'action.recall': 'Recall this prompt',
      'action.recall.hint': 'Rewind to before this prompt and put its text back in the composer',
      'action.send': 'Rewind and fill',
      'action.cancel': 'Cancel',
      'action.copy': 'Copy',
      'action.copied': 'Copied',
      'state.working': 'Rewinding…',
      'error.noTurn': 'This prompt is not in the loaded history yet; scroll up a page and retry',
      'error.noBinding': 'This session is not connected yet; try again in a moment',
      'error.fork': 'Rewind failed',
      'error.empty': 'The text cannot be empty',
      'error.media': 'This prompt carries images or files; a rewind can only restore its text',
      'error.queued': 'Drafts are waiting in the composer; a rewind cancels the running turn and clears them, so send or discard them first',
      'error.busy': 'Another rewind is running for this session; try again in a moment',
      'error.notOnSurface': 'This prompt is no longer part of the current model history (compacted, or covered by an earlier rewind); try another one',
      'error.append': 'The Host refused this rewind; check the log for the reason',
      'error.endpoint': 'The Host half did not load (rewind endpoint 404); restart DSH or check that this package is installed whole',
      'error.draft': 'The session was rewound, but the composer refused the text; it is on the clipboard',
      'editor.label': 'Rewrite this prompt',
      'clock.md': '{m}/{d}',
      'clock.ymd': '{y}/{m}/{d}',
    };

    /** Rewind landing window: how long to wait for the child Session binding. */
    const BINDING_WAIT_MS = 6000;
    /** Second window used when the first draft write did not land. */
    const BINDING_RETRY_MS = 15000;
    const BINDING_POLL_MS = 80;

    /** Fallback handle for the plugin context when a registration drops its props. */
    let pluginCtx;

    /** Sessions with a rewind already running, so two rows cannot fork at once. */
    const inFlight = new Set();

    /** Read the durable event off one `SessionEventLikeEntry` (or a bare event). */
    function eventOf(entry) {
      if (entry === null || typeof entry !== 'object') return undefined;
      const inner = entry.event;
      const event = inner !== null && typeof inner === 'object' ? inner : entry;
      if (typeof event.seq !== 'number' || typeof event.type !== 'string') return undefined;
      return event;
    }

    /** Concatenate the text blocks of one message content array. */
    function textOfContent(content) {
      if (!Array.isArray(content)) return '';
      const parts = [];
      for (const block of content) {
        if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
          parts.push(block.text);
        }
      }
      return parts.join('');
    }

    /**
     * Split one message content array the way the host's user bubble expects:
     * plain text, attachments, and everything else as extra blocks.
     */
    function contentParts(content) {
      const texts = [];
      const attachments = [];
      const rest = [];
      const blocks = Array.isArray(content) ? content : [];
      for (const block of blocks) {
        if (block === null || typeof block !== 'object') continue;
        if (block.type === 'text' && typeof block.text === 'string') {
          texts.push(block.text);
        } else if (block.type === 'image' && block.attachment !== undefined) {
          attachments.push({ type: 'image', image: { attachment: block.attachment } });
        } else if (block.type === 'file' && block.attachment !== undefined) {
          attachments.push({ type: 'file', file: block.attachment });
        } else {
          rest.push(block);
        }
      }
      return { text: texts.join(''), attachments, rest };
    }

    /**
     * Locate one prompt in the loaded window.
     *
     * An in-place rewind needs no turn boundary: the Host replaces the model
     * surface from this prompt's own surface node onward. The client still needs
     * the text to hand back to the composer, whether the row is a prompt at all,
     * and whether it carries media the composer cannot restore.
     *
     * @param binding - retained Session binding carrying the live event window.
     * @param seq - the prompt's `user/message` seq.
     * @returns the text, the authorship flag and the media flag, or undefined when
     *   the prompt is not in the loaded window.
     */
    function findPrompt(binding, seq) {
      const source = binding === undefined ? undefined : binding.eventSource;
      if (source === undefined || typeof source.getSnapshot !== 'function') return undefined;
      const snapshot = source.getSnapshot();
      const entries = snapshot !== undefined && Array.isArray(snapshot.entries) ? snapshot.entries : [];

      let prompt;
      for (const entry of entries) {
        const event = eventOf(entry);
        if (event === undefined || event.seq !== seq) continue;
        prompt = event;
        break;
      }
      if (prompt === undefined || prompt.type !== 'user/message') return undefined;

      const origin = prompt.data === null || typeof prompt.data !== 'object' ? undefined : prompt.data.source;
      const content = prompt.data === undefined ? undefined : prompt.data.content;
      return {
        seq,
        text: textOfContent(content),
        authored: origin !== null && typeof origin === 'object' && origin.kind === 'user',
        media: Array.isArray(content)
          ? content.some((block) => block !== null && typeof block === 'object' && block.type !== 'text')
          : false,
      };
    }


    /** Human-readable failure text for an unknown rejection. */
    function messageOf(error) {
      if (error === null || typeof error !== 'object') return String(error);
      const code = typeof error.code === 'string' ? error.code : '';
      const message = typeof error.message === 'string' ? error.message : '';
      if (code !== '' && message !== '') return code + ': ' + message;
      if (message !== '') return message;
      if (code !== '') return code;
      return String(error);
    }

    /**
     * Write one prompt into a Session's composer once that Session is bound.
     *
     * Uses the Conversation draft-initialization face, so the text is adopted by
     * the editor, published to the input store, and persisted as the draft.
     *
     * @returns resolves true when the draft was adopted, false when the window
     *   expired or the composer stayed blocked.
     */
    function fillComposer(ctx, childId, text, waitMs) {
      return new Promise((resolve) => {
        const deadline = Date.now() + waitMs;
        const attempt = () => {
          const conversation = typeof ctx.get === 'function' ? ctx.get('conversation') : undefined;
          const input = conversation === undefined || conversation === null ? undefined : conversation.input;
          const binding = ctx.sessions.binding(childId);
          if (input !== undefined && typeof input.requestDraftInitialization === 'function' && binding !== undefined) {
            let outcome;
            try {
              outcome = input.requestDraftInitialization(binding, { prompt: text, clearPreviousDraft: true });
            } catch (error) {
              console.warn('[message-rewind] draft initialization rejected:', error);
              resolve(false);
              return;
            }
            // `blocked` means the composer is mid-submission; the write did not land.
            if (outcome !== 'blocked') {
              resolve(true);
              return;
            }
          }
          if (Date.now() >= deadline) {
            resolve(false);
            return;
          }
          window.setTimeout(attempt, BINDING_POLL_MS);
        };
        attempt();
      });
    }

    /** Masks registered for this page: one per completed in-place rewind. */
    const masks = [];

    /**
     * Claim the shadowed events away from the Chat target.
     *
     * `match(event)` receives the event only — no session id — so the mask cannot
     * be a `seq >= cut` test: every session has events in that range and their
     * rows would vanish too. Identity is the only session-safe key, and the inner
     * event objects are exactly what the assembler hands to `match`.
     *
     * Returning `exclusive` skips every other Definition's *acceptance* on this
     * target and skips the target's fallback, so no Chat node is produced. Other
     * Definitions still run their own `match` first — exclusivity only decides who
     * gets accepted — so a match here stays cheap and side-effect free.
     */
    const maskDefinition = {
      kind: 'message-rewind-mask',
      target: 'chat',
      match(event) {
        if (event === undefined || event === null || masks.length === 0) return null;
        for (const mask of masks) {
          if (!mask.events.has(event)) continue;
          // A unique id per event: the context is keyed by it, and the builder below
          // produces nothing, so each masked event simply resolves to no node.
          return { id: mask.id + ':' + String(event.seq), role: 'start', exclusive: true };
        }
        return null;
      },
      // A Definition that declares `target` must also declare `buildViewNode`, and the
      // lifecycle hooks are called for every accepted match.
      start() {
        return null;
      },
      update() {
        return null;
      },
      buildViewNode() {
        return null;
      },
    };

    /** Resolve the Conversation event registry, or undefined when it is unavailable. */
    function eventRegistry(ctx) {
      const conversation = typeof ctx.get === 'function' ? ctx.get('uiConversation') : undefined;
      if (conversation === undefined || conversation === null) return undefined;
      const events = conversation.events;
      return events === undefined || events === null ? undefined : events;
    }

    /** Disposer of the currently registered mask Definition. */
    let maskDisposer;

    /**
     * Replace the mask Definition so the registry rebuilds every binding once.
     *
     * A null view cannot withdraw an already materialized node incrementally, so the
     * roster change is what actually makes the shadowed rows disappear.
     */
    function reinstallMask(ctx) {
      const events = eventRegistry(ctx);
      if (events === undefined || typeof events.register !== 'function') return;
      if (typeof maskDisposer === 'function') {
        try {
          maskDisposer();
        } catch (error) {
          /* already disposed */
        }
        maskDisposer = undefined;
      }
      try {
        maskDisposer = events.register(maskDefinition);
      } catch (error) {
        console.warn('[message-rewind] could not install the transcript mask:', error);
      }
    }

    /**
     * (Re)collect the event objects one mask covers.
     *
     * A replacement or resync rebuilds the window with fresh objects, which would
     * silently unmask every row, so the set is recollected on the event-source
     * notification instead of being cached once.
     *
     * @returns true when the collected set actually changed.
     */
    function refreshMask(mask, binding) {
      const source = binding === undefined ? undefined : binding.eventSource;
      if (source === undefined || typeof source.getSnapshot !== 'function') return false;
      const snapshot = source.getSnapshot();
      const entries = snapshot !== undefined && Array.isArray(snapshot.entries) ? snapshot.entries : [];
      const collected = [];
      for (const entry of entries) {
        const event = eventOf(entry);
        if (event === undefined || event.seq < mask.from || event.seq > mask.to) continue;
        collected.push(event);
      }
      // Every covered object must still be the one the mask holds: a replace or a
      // resync keeps the count and often both ends while swapping interior events.
      if (mask.count === collected.length && collected.every((event) => mask.events.has(event))) return false;
      const events = new WeakSet();
      for (const event of collected) events.add(event);
      mask.events = events;
      mask.count = collected.length;
      return true;
    }

    /**
     * Register one mask for a rewound range, subscribe it to window changes, and
     * force the rebuild that hides the rows.
     */
    /**
     * Create one mask for a rewound range, subscribe it to window changes, and
     * report whether it was new.
     *
     * Masks are keyed by (session, marker): fork seeds keep the same message ids, so
     * a marker inherited by another session must neither hide this one's rows nor be
     * skipped as a duplicate.
     */
    function createMask(ctx, sessionId, from, to, markerId) {
      const key = sessionId + ':' + markerId;
      if (masks.some((mask) => mask.key === key)) return false;
      const binding = ctx.sessions.binding(sessionId);
      const mask = { key, id: markerId, sessionId, from, to, events: new WeakSet(), count: -1, stop: undefined };
      masks.push(mask);
      refreshMask(mask, binding);
      const source = binding === undefined ? undefined : binding.eventSource;
      if (source !== undefined && typeof source.subscribe === 'function') {
        mask.stop = source.subscribe(() => {
          if (refreshMask(mask, binding)) reinstallMask(ctx);
        });
      }
      return true;
    }

    /** Add one mask for a rewind this page just performed, then rebuild once. */
    function addMask(ctx, sessionId, from, to, markerId) {
      const id = markerId === undefined ? 'live:' + from + ':' + to : markerId;
      if (createMask(ctx, sessionId, from, to, id)) reinstallMask(ctx);
    }

    /**
     * Rebuild this session's masks from the durable markers in its own window.
     *
     * A mask lives in page memory, so a reload would otherwise bring every rewound
     * row back. Each replacement carries `message-rewind:<from>:<ts>` in its message
     * id; the hidden tail ends one event before the marker itself, because terminal
     * non-surface rows (a turn error, for example) sit after the last surface node.
     */
    function ensureMasks(ctx, sessionId) {
      const binding = ctx.sessions.binding(sessionId);
      if (binding === undefined) return;
      const source = binding.eventSource;
      if (source === undefined || typeof source.getSnapshot !== 'function') return;
      const snapshot = source.getSnapshot();
      const entries = snapshot !== undefined && Array.isArray(snapshot.entries) ? snapshot.entries : [];

      let added = false;
      for (const entry of entries) {
        const event = eventOf(entry);
        if (event === undefined || event.type !== 'system/message') continue;
        const data = event.data;
        const message = data === null || typeof data !== 'object' ? undefined : data.message;
        const id = message === null || typeof message !== 'object' ? undefined : message.id;
        if (typeof id !== 'string' || !id.startsWith('message-rewind:')) continue;
        const from = Number(id.split(':')[1]);
        if (!Number.isSafeInteger(from) || from < 0) continue;
        if (createMask(ctx, sessionId, from, event.seq - 1, id)) added = true;
      }
      if (added) reinstallMask(ctx);
    }

    /** POST one rewind to the Host half and map its refusal onto a message key. */
    async function requestRewind(sessionId, seq) {
      let response;
      try {
        response = await fetch('/api/message-rewind/rewind', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId, seq }),
        });
      } catch (error) {
        return { ok: false, reason: 'error.fork', detail: messageOf(error) };
      }
      let body;
      try {
        body = await response.json();
      } catch (error) {
        // A missing route answers with the page or a plain 404 rather than our JSON.
        return { ok: false, reason: response.status === 404 ? 'error.endpoint' : 'error.fork', detail: 'HTTP ' + String(response.status) };
      }
      if (body === null || typeof body !== 'object') return { ok: false, reason: 'error.endpoint', detail: 'HTTP ' + String(response.status) };
      if (body.ok === true) return { ok: true, cutSeq: body.cutSeq, endSeq: body.endSeq, markerSeq: body.markerSeq, markerId: body.markerId };

      const error = body.error === undefined || body.error === null ? {} : body.error;
      const map = {
        queued: 'error.queued',
        'not-on-surface': 'error.notOnSurface',
        'not-a-prompt': 'error.noTurn',
        'system-head': 'error.notOnSurface',
        'no-surface': 'error.notOnSurface',
        'no-tail': 'error.notOnSurface',
        'session-unknown': 'error.noBinding',
        'append-rejected': 'error.append',
        'cancel-failed': 'error.append',
      };
      const code = typeof error.code === 'string' ? error.code : '';
      return { ok: false, reason: map[code] ?? 'error.fork', detail: typeof error.message === 'string' ? error.message : undefined };
    }

    /**
     * Rewind one session in place: replace the model surface from this prompt on,
     * hide the same range in the transcript, and put the text back into the composer
     * of the same session.
     *
     * The draft write is awaited, so a silent loss cannot be reported as success. A
     * rewind already running for this Session refuses a second one.
     */
    async function rewind(ctx, sessionId, seq, text) {
      if (inFlight.has(sessionId)) return { ok: false, reason: 'error.busy' };
      inFlight.add(sessionId);
      try {
        const binding = ctx.sessions.binding(sessionId);
        if (binding === undefined) return { ok: false, reason: 'error.noBinding' };
        const located = findPrompt(binding, seq);
        if (located === undefined || located.authored === false) return { ok: false, reason: 'error.noTurn' };
        if (located.media) return { ok: false, reason: 'error.media' };

        const replacement = text === undefined ? located.text : text;
        const result = await requestRewind(sessionId, seq);
        if (!result.ok) {
          if (result.detail !== undefined) console.warn('[message-rewind] rewind refused:', result.reason, result.detail);
          return result;
        }

        addMask(ctx, sessionId, result.cutSeq, result.markerSeq - 1, result.markerId);

        let filled = await fillComposer(ctx, sessionId, replacement, BINDING_WAIT_MS);
        if (!filled) filled = await fillComposer(ctx, sessionId, replacement, BINDING_RETRY_MS);
        if (!filled) {
          // The rewind itself succeeded; never lose the text on a composer that
          // refused the write.
          const copied = await writeClipboard(replacement);
          if (copied) {
            console.error('[message-rewind] rewound, but the composer never adopted the recalled text; the text is on the clipboard');
          } else {
            console.error('[message-rewind] rewound, and the recalled text could not be restored anywhere. Text follows:\n' + replacement);
          }
        }

        return { ok: true, text: located.text, filled };
      } finally {
        inFlight.delete(sessionId);
      }
    }

    /** Copy plain text with the Clipboard API, falling back to a hidden textarea. */
    async function writeClipboard(text) {
      try {
        if (navigator.clipboard !== undefined && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text);
          return true;
        }
      } catch (error) {
        /* fall through to the legacy path */
      }
      try {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.top = '0';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        return ok;
      } catch (error) {
        return false;
      }
    }

    function pad2(value) {
      return value < 10 ? '0' + String(value) : String(value);
    }

    /** Interpolate `{name}` placeholders when a locale value carries them. */
    function formatClock(time, t, now) {
      if (typeof time !== 'number' || !Number.isFinite(time)) return '';
      const at = new Date(time);
      const today = new Date(now);
      const clock = pad2(at.getHours()) + ':' + pad2(at.getMinutes());
      if (at.getFullYear() === today.getFullYear() && at.getMonth() === today.getMonth() && at.getDate() === today.getDate()) {
        return clock;
      }
      const params = { y: at.getFullYear(), m: at.getMonth() + 1, d: at.getDate() };
      return (at.getFullYear() === today.getFullYear() ? t('clock.md', params) : t('clock.ymd', params)) + ' ' + clock;
    }

    function IconCopy() {
      return h(
        'svg',
        { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
        h('rect', { x: 5.4, y: 5.4, width: 8, height: 8, rx: 1.8 }),
        h('path', { d: 'M10.6 5.4V3.7A1.7 1.7 0 0 0 8.9 2H3.7A1.7 1.7 0 0 0 2 3.7v5.2a1.7 1.7 0 0 0 1.7 1.7h1.7' }),
      );
    }

    function IconCheck() {
      return h(
        'svg',
        { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
        h('path', { d: 'M3.2 8.6 6.4 11.8 12.8 4.6' }),
      );
    }

    /** Small bent arrow: recall the prompt back into the composer. */
    function IconRecall() {
      return h(
        'svg',
        { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
        h('path', { d: 'M4.4 5.6h5.9a3.4 3.4 0 0 1 0 6.8H6.7' }),
        h('path', { d: 'M6.7 2.9 4.2 5.6l2.5 2.7' }),
      );
    }

    /** A pen writing on a sheet of paper. */
    function IconEdit() {
      return h(
        'svg',
        { viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
        h('path', { d: 'M9.6 2.3H3.9a1.4 1.4 0 0 0-1.4 1.4v8.3a1.4 1.4 0 0 0 1.4 1.4h8.3a1.4 1.4 0 0 0 1.4-1.4V7.3' }),
        h('path', { d: 'M12.7 1.9 14 3.2l-5.8 5.8-2.1.7.7-2.1z' }),
      );
    }

    const styles = `
.mrw-row { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
.mrw-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  height: calc(28px + var(--dsh-content-font-delta, 0px));
}
.mrw-time {
  padding-right: 10px;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(24px + var(--dsh-content-font-delta, 0px));
  color: var(--dsw-alias-label-tertiary);
  white-space: nowrap;
}
.mrw-action {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: calc(28px + var(--dsh-content-font-delta, 0px));
  height: calc(28px + var(--dsh-content-font-delta, 0px));
  padding: 6px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: none;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}
.mrw-action svg { width: calc(15px + var(--dsh-content-font-delta, 0px)); height: calc(15px + var(--dsh-content-font-delta, 0px)); }
.mrw-action:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-secondary); }
.mrw-action:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -2px; }
.mrw-action:disabled { cursor: default; opacity: 0.4; }
.mrw-action:disabled:hover { background: none; color: var(--dsw-alias-label-tertiary); }
.mrw-note { font-size: 12px; line-height: 1.4; color: var(--dsw-alias-label-secondary); text-align: right; }
.mrw-note[data-tone="error"] { color: var(--dsw-alias-state-error-primary); }
.mrw-editor {
  box-sizing: border-box;
  align-self: flex-end;
  width: min(calc(var(--dsh-chat-content-width, 748px) * 0.702), 82%);
  min-width: min(320px, 100%);
  padding: 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-alias-bg-layer-1);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.mrw-textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 72px;
  max-height: 240px;
  resize: vertical;
  padding: 6px 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: var(--dsh-content-font-size, 14px);
  line-height: 1.5;
}
.mrw-textarea:focus { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: -1px; }
.mrw-editor-actions { display: flex; gap: 6px; justify-content: flex-end; }
.mrw-button {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}
.mrw-button:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
.mrw-button[data-tone="primary"] { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
.mrw-button:disabled { cursor: default; opacity: 0.55; }
@media (hover: hover) {
  /* Same rule the host applies: an input row hides its actions once a later input
     row exists, whichever of the two input kinds that later row is. */
  :is([data-chat-flow-kind="user"], [data-chat-flow-kind="steering"]):has(
      ~ :is([data-chat-flow-kind="user"], [data-chat-flow-kind="steering"])
    )
    .mrw-actions {
    opacity: 0;
    transition: opacity 80ms;
  }
  :is([data-chat-flow-kind="user"], [data-chat-flow-kind="steering"]):has(
      ~ :is([data-chat-flow-kind="user"], [data-chat-flow-kind="steering"])
    ):hover
    .mrw-actions,
  :is([data-chat-flow-kind="user"], [data-chat-flow-kind="steering"]):has(
      ~ :is([data-chat-flow-kind="user"], [data-chat-flow-kind="steering"])
    ):focus-within
    .mrw-actions {
    opacity: 1;
  }
}
`;

    /** Fallback bubble used only when the host Factory seat is unavailable. */
    function FallbackBubble({ text }) {
      return h(
        'div',
        {
          style: {
            background: 'var(--dsw-specific-bubble)',
            borderRadius: 'var(--dsw-radius-xl)',
            padding: '10px 16px',
            maxWidth: '100%',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            color: 'var(--dsw-alias-label-primary)',
            fontSize: 'var(--dsh-content-font-size, 14px)',
          },
        },
        text,
      );
    }

    /**
     * The `user` Chat node renderer: the host's user bubble plus this package's
     * recall and edit controls, mounted on the message the controls act on.
     */
    function UserMessageRewind(props) {
      const ctx = props.ctx === undefined ? pluginCtx : props.ctx;
      const t = props.t;
      const sessionId = props.sessionId;
      const node = props.node;
      const renderFactorySlot = props.renderFactorySlot;
      const loadImage = props.loadImage;

      const data = node !== null && typeof node === 'object' && node.data !== null && typeof node.data === 'object' ? node.data : {};
      // A ChatNode carries the anchor as `anchorSeq`; the node's own state keeps the
      // same number as `seq`. Accept either so a shape change cannot blank the row.
      const seq =
        node !== null && typeof node === 'object' && typeof node.anchorSeq === 'number'
          ? node.anchorSeq
          : typeof data.seq === 'number'
            ? data.seq
            : undefined;
      const authored = data.source !== null && typeof data.source === 'object' && data.source.kind === 'user';

      const parts = React.useMemo(() => contentParts(data.content), [data.content]);
      const prepared = React.useMemo(
        () => ({
          text: parts.text,
          attachments: parts.attachments,
          extraBlocks: parts.rest,
          ...(data.referenceLabels === undefined ? {} : { referenceLabels: data.referenceLabels }),
        }),
        [parts, data.referenceLabels],
      );
      const facts = React.useMemo(
        () => ({
          ...(data.referenceLabels === undefined ? {} : { sessionLabels: data.referenceLabels }),
          ...(data.skillNames === undefined ? {} : { skillNames: data.skillNames }),
        }),
        [data.referenceLabels, data.skillNames],
      );

      const [phase, setPhase] = React.useState('idle');
      const [note, setNote] = React.useState('');
      const [editing, setEditing] = React.useState(false);
      const [draft, setDraft] = React.useState('');
      const [copied, setCopied] = React.useState(false);
      const areaRef = React.useRef(null);
      const copyTimer = React.useRef(null);
      const copyPending = React.useRef(false);
      const focusTimer = React.useRef(null);
      const mounted = React.useRef(true);

      // Every rendered prompt row re-asserts this session's masks, so a reload (or a
      // window replacement that outlived the page) still hides the rewound tail.
      React.useEffect(() => {
        if (ctx === undefined || ctx === null || seq === undefined) return;
        ensureMasks(ctx, sessionId);
      }, [ctx, sessionId, seq]);

      React.useEffect(
        () => () => {
          mounted.current = false;
          copyPending.current = false;
          if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
          if (focusTimer.current !== null) window.clearTimeout(focusTimer.current);
        },
        [],
      );

      const onCopy = React.useCallback(() => {
        if (copied || copyPending.current) return;
        copyPending.current = true;
        void writeClipboard(parts.text).then((ok) => {
          copyPending.current = false;
          if (!ok || !mounted.current) return;
          setCopied(true);
          // One owned timer at a time; overlapping copies must not orphan a handle.
          if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
          copyTimer.current = window.setTimeout(() => {
            copyTimer.current = null;
            if (mounted.current) setCopied(false);
          }, 1000);
        });
      }, [copied, parts.text]);

      const run = React.useCallback(
        async (text) => {
          if (seq === undefined) {
            setPhase('error');
            setNote(t('error.noTurn'));
            return;
          }
          setPhase('working');
          setNote(t('state.working'));
          try {
            const result = await rewind(ctx, sessionId, seq, text);
            if (!mounted.current) return;
            if (!result.ok) {
              setPhase('error');
              setNote(t(result.reason));
              return;
            }
            if (result.filled === false) {
              setPhase('error');
              setNote(t('error.draft'));
              return;
            }
            setEditing(false);
            setPhase('idle');
            setNote('');
          } catch (error) {
            if (!mounted.current) return;
            setPhase('error');
            setNote(t('error.fork') + ' — ' + messageOf(error));
          }
        },
        [ctx, sessionId, seq, t],
      );

      const onRecall = React.useCallback(() => {
        if (phase === 'working') return;
        void run(undefined);
      }, [phase, run]);

      const onEdit = React.useCallback(() => {
        if (phase === 'working') return;
        const binding = ctx === undefined || ctx === null ? undefined : ctx.sessions.binding(sessionId);
        const located = binding === undefined || seq === undefined ? undefined : findPrompt(binding, seq);
        if (located === undefined || located.authored === false) {
          setPhase('error');
          setNote(t('error.noTurn'));
          return;
        }
        if (located.media) {
          setPhase('error');
          setNote(t('error.media'));
          return;
        }
        setDraft(located.text);
        setEditing(true);
        setNote('');
        setPhase('idle');
        focusTimer.current = window.setTimeout(() => {
          focusTimer.current = null;
          const area = areaRef.current;
          if (area === null) return;
          // The row is already on screen; never let focus scroll the transcript.
          area.focus({ preventScroll: true });
          const end = area.value.length;
          area.setSelectionRange(end, end);
        }, 0);
      }, [ctx, phase, seq, sessionId, t]);

      const onCancel = React.useCallback(() => {
        // A fork already in flight owns the row; cancelling must not re-arm it.
        if (phase === 'working') return;
        setEditing(false);
        setNote('');
        setPhase('idle');
      }, [phase]);

      const onCommit = React.useCallback(() => {
        if (phase === 'working') return;
        if (draft.trim() === '') {
          setPhase('error');
          setNote(t('error.empty'));
          return;
        }
        void run(draft);
      }, [draft, phase, run, t]);

      const busy = phase === 'working';
      const now = Date.now();
      const clock = formatClock(data.time, t, now);

      const bubble =
        typeof renderFactorySlot === 'function'
          ? renderFactorySlot('conversation.chat.user.content', {
              content: prepared,
              loadImage,
              facts,
              interactive: true,
            })
          : h(FallbackBubble, { text: parts.text });

      const controls = authored
        ? h(
            'div',
            { className: 'mrw-actions' },
            clock === '' ? null : h('span', { className: 'mrw-time' }, clock),
            h(
              'button',
              {
                type: 'button',
                className: 'mrw-action',
                title: copied ? t('action.copied') : t('action.copy'),
                'aria-label': copied ? t('action.copied') : t('action.copy'),
                onClick: onCopy,
              },
              copied ? h(IconCheck, null) : h(IconCopy, null),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'mrw-action',
                title: t('action.edit.hint'),
                'aria-label': t('action.edit'),
                disabled: busy || editing,
                onClick: onEdit,
              },
              h(IconEdit, null),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'mrw-action',
                title: t('action.recall.hint'),
                'aria-label': t('action.recall'),
                disabled: busy || editing,
                onClick: onRecall,
              },
              h(IconRecall, null),
            ),
          )
        : null;

      return h(
        'div',
        { className: 'mrw-row', 'data-dsh-message-rewind': seq === undefined ? undefined : String(seq) },
        bubble,
        controls,
        note === ''
          ? null
          : h(
              'span',
              {
                className: 'mrw-note',
                'data-tone': phase === 'error' ? 'error' : undefined,
                role: phase === 'error' ? 'alert' : undefined,
              },
              note,
            ),
        editing
          ? h(
              'div',
              { className: 'mrw-editor' },
              h('textarea', {
                ref: areaRef,
                className: 'mrw-textarea',
                value: draft,
                'aria-label': t('editor.label'),
                spellCheck: false,
                // The submitted text is already captured; further edits would vanish.
                readOnly: busy,
                onChange: (event) => setDraft(event.target.value),
                onKeyDown: (event) => {
                  // IME composition owns these keys; never act on a half-composed line.
                  if (event.nativeEvent !== undefined && event.nativeEvent.isComposing === true) return;
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    onCancel();
                    return;
                  }
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    onCommit();
                  }
                },
              }),
              h(
                'div',
                { className: 'mrw-editor-actions' },
                h(
                  'button',
                  { type: 'button', className: 'mrw-button', disabled: busy, onClick: onCancel },
                  t('action.cancel'),
                ),
                h(
                  'button',
                  { type: 'button', className: 'mrw-button', 'data-tone': 'primary', disabled: busy, onClick: onCommit },
                  t('action.send'),
                ),
              ),
            )
          : null,
      );
    }

    return {
      inject: ['slots', 'sessions', 'locale', 'uiConversation'],
      apply(ctx) {
        pluginCtx = ctx;
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'message-rewind: dictionaries');
        ctx.effect(() => {
          const tag = document.createElement('style');
          tag.setAttribute('data-dsh-message-rewind', '');
          tag.textContent = styles;
          document.head.appendChild(tag);
          return () => {
            tag.remove();
          };
        }, 'message-rewind: stylesheet');
        // Unload must drop the mask Definition and every event-source subscription,
        // or a reloaded page would keep claiming events with a stale roster.
        ctx.effect(
          () => () => {
            for (const mask of masks) {
              if (typeof mask.stop === 'function') {
                try {
                  mask.stop();
                } catch (error) {
                  /* already gone */
                }
              }
            }
            masks.length = 0;
            if (typeof maskDisposer === 'function') {
              try {
                maskDisposer();
              } catch (error) {
                /* already gone */
              }
              maskDisposer = undefined;
            }
          },
          'message-rewind: masks',
        );
        ctx.slots.inject('conversation.chat.node', () =>
          ctx.slots.register(
            {
              name: 'conversation.chat.node',
              key: 'user',
              // Lower priority wins the cell, the same native shadowing the shipped
              // renderers use for their own replacements.
              priority: -1,
              locale: NS,
              inject: () => ({ ctx }),
            },
            UserMessageRewind,
          ),
        );
      },
    };
  },
});
