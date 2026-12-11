# Script Extension

This template adds to Ghostex's chat: a row in the chat box's Extensions menu,
and a small HTML slot above the chat box. Needs a Ghostex with chat extensions.

## How it works

A script extension is JavaScript that gxserver runs in its own QuickJS engine,
never in the app. It draws nothing: the manifest's `contributes` lists the
actions and slots (Settings and the install card show them before any code
runs), and `index.js` binds handlers to those ids. Ghostex draws the menu rows
natively and the slots as small web pages, on the desktop and the phone (the
web build shows actions only).

The code gets the built-in `ghostex` module and nothing else: no files, no
network, no processes, and `require` reaches only files in this folder.
`ghostex.d.ts` describes the whole API; `// @ts-check` in `index.js` makes your
editor check against it.

```js
const gx = require("ghostex");
module.exports = gx.defineExtension((ctx) => {
  ctx.addAction({ id, run: async (event) => {} });       // event = {session, draft: {text, caret, revision}}
  ctx.composer.replace(event, text);                      // composer.write
  ctx.composer.insert(event, text);                       // composer.write
  ctx.toast(event, { text, undo: true });
  await ctx.ai.quick(prompt);                             // ai.quick
  await ctx.session(sessionRef);                          // chat.read: {title, agent, project, lastReply}
  ctx.on("reply.done", ({ session, reply }) => {});       // chat.read
  ctx.on("message.sent", ({ session, text }) => {});      // chat.read
  ctx.addSlot({ id, render: (session) => ({ html, height }) || null, onMessage: async (event, data) => {} });
  ctx.slots.refresh(session);                             // re-runs render (every session without one)
  await ctx.storage.get(key); await ctx.storage.set(key, value);   // Promises that settle at once
  console.log("…");                                       // ghostex extensions logs <id>
});
```

`render` runs for every session in the sidebar, not only the open chat, and
may return a Promise: one that settles within 50 ms shows at once, a slower one
when it settles. Limits: 32 MB of memory, a plain render returns within 50 ms,
a handler within 30 seconds. An extension that keeps failing is switched off, with the reason in
Settings.

### Slot pages

A slot's `render` returns the page's HTML. gxserver serves it with a small
bridge already in `window.ghostex`:

| Call | Does |
| --- | --- |
| `ghostex.send(data)` | Hands `data` to the slot's `onMessage`; resolves with Ghostex's answer |
| `ghostex.setDraft(text)` | Puts `text` in the chat box (needs `composer.write`); never sends |
| `ghostex.theme` | `{dark, accent, background, foreground, muted, border, font}` |
| `ghostex.onTheme(fn)` | Calls `fn` when the theme changes |
| `ghostex.resize(height)` | Asks for a new height, 24 to 320 points |

The page has no network beyond Ghostex's own slot routes, so keep its styles and
scripts inline. Use `ghostex.theme` for colours so the slot matches the chat in
every theme.

## Start a new extension

1. From the repository root, run
   `node tooling/new-extension.mjs script <your-kebab-case-id>`.
2. Replace the manifest metadata and `icon.svg`, and list your actions and
   slots under `contributes`.
3. Run it in place while you work:

   ```sh
   ghostex extensions dev extensions/<your-id>
   ```

   Ghostex runs the folder as it is (marked Dev in Settings) and reloads it
   when you save; a change that fails to load keeps the last good version.
   Run it from your own terminal (an agent's session is refused, since a Dev
   folder gets every permission it declares without asking).
   `ghostex extensions dev --stop <your-id>` ends it.
4. Follow what it logs:

   ```sh
   ghostex extensions logs <your-id> --follow
   ```

5. Run `node tooling/validate.mjs`.

A script extension has no build step: `index.js` is both the reviewed source and
what Ghostex runs, so there is no `src/` or `dist/`.

## Permissions

- `composer.read`: the chat box's draft comes with each click, so the action can
  read it.
- `composer.write`: the action can replace the draft (with Undo), and the slot's
  button can fill it.

The others a script extension may ask for are `ai.quick` (one answer from the
user's Quick tasks model) and `chat.read` (a session's title, agent, project
and last reply, the `reply.done` event after each finished agent turn, and the
`message.sent` event when the user sends a message).
