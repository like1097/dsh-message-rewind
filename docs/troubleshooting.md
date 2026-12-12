# Troubleshooting

## The icons do not appear at all

1. Confirm the row exists in the loader:
   ```bash
   dsh --profile <profile> --dump-config | grep message-rewind
   ```
   Expected: a row named `message-rewind` pointing at `dsh-message-rewind`.
2. If the row is missing, the bundle is not selected. Check `package.json` → `dsh.profile.bundles` in the profile directory.
3. If the row is present but the page shows nothing, refresh the browser page. The client half loads with the page, and HMR does not always reload a freshly added client module.

## The icons appear on some messages but not others

Only prompts you authored get controls. The plugin checks `data.source.kind === 'user'` on the Chat node.

- **Steering messages** (sent while a turn is running) render with the shipped `steering` renderer — no controls by design.
- **Injected context** (`runtime-context`, teammate messages, wake-up notices) also renders elsewhere.
- **Pending submissions** (the local echo between pressing Enter and the durable row appearing) are separate components.

## "This prompt is not in the loaded history yet"

The plugin answers only from the loaded event window; it never fetches older pages itself.

Scroll up until the turn above this prompt is visible, then retry. If the prompt is the oldest loaded turn of a very long session you may also see the `too close to the start of the loaded history` variant — same fix.

## "Queued messages sit next to this prompt"

At the rewind point the inbox still holds work. Opening the child session resumes its driver, and the driver starts a turn whenever the inbox has pending items — the rewound conversation would immediately send something you did not type.

Clear the composer queue (send or delete the queued items), then rewind again.

The usual cause is a prompt you queued while the previous turn was still running: its enqueue sits inside that turn, so it lands inside the prefix.

## "This prompt carries images or files"

Draft initialization accepts text. Rewinding a media prompt would silently turn it into a text-only prompt, so the plugin refuses.

Recall it by hand: copy the text, delete the turn, resend.

## Rewound, but the composer is empty

The draft write never landed. The plugin retries for 6 s and then 15 s; after that it copies the replacement text to the clipboard and logs:

```
[message-rewind] rewound, but the composer never adopted the recalled text; the text is on the clipboard
```

Paste it into the composer. If the clipboard write also failed, the console error carries the full text.

Causes worth checking: the composer was mid-submission when the child opened, or another plugin replaced the input seat.

## Two sessions with similar titles

`fork` inherits the title. The parent gains a ` (rewound)` suffix at the moment of the rewind, so the sidebar shows:

```
How do I make this script run on macOS        ← the rewound child (current)
How do I make this script run on macOS (rewound)   ← the original
```

Rename either one, or archive the original.

## Nothing happens when I press the icons

Check the console for `[message-rewind]` lines:

| Line | Meaning |
|---|---|
| `draft initialization rejected:` | the composer refused the write (see above) |
| `parent title rename rejected:` | the suffix was not applied; cosmetic only |
| `rewound, but the composer never adopted…` | see above |

If there is no line at all, the click never reached the plugin — reload the page.

## After an upgrade of DSH

If the message row renders but the icons are gone, or the row itself looks wrong, the Chat node contract probably moved. Two graceful paths already exist:

- missing `renderFactorySlot` → the plugin renders a plain text bubble instead of crashing;
- unknown node shape → no controls, message still renders.

Open an issue with the DSH version, the console output, and whether the bubble or only the controls are affected.
