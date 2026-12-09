// @ts-check
/// <reference path="./ghostex.d.ts" />

// A script extension runs in gxserver's QuickJS engine, never in the app. It draws nothing itself:
// the manifest's `contributes` says which actions and slots exist, and this file binds handlers to
// those ids. Everything it does goes through `ctx`; logs go to `ghostex extensions logs <id>`.

const gx = require("ghostex");

module.exports = gx.defineExtension((ctx) => {
  // A row in the chat box's Extensions menu. `needsDraft` hides it while the draft is empty.
  ctx.addAction({
    id: "uppercase",
    /** @param {import("ghostex").ActionEvent} event */
    run: async (event) => {
      const text = event.draft.text;
      if (!text.trim()) {
        ctx.toast(event, { text: "Type something first" });
        return;
      }
      ctx.composer.replace(event, text.toUpperCase());
      ctx.toast(event, { text: "Draft uppercased", undo: true });
    },
  });

  // A small HTML page above the chat box. Return null from render to show nothing in a session.
  ctx.addSlot({
    id: "hello",
    /** @param {import("ghostex").SessionRef} session */
    render: (session) => ({ html: helloPage(session) }),
    /**
     * @param {import("ghostex").SlotMessageEvent} event
     * @param {unknown} data
     */
    onMessage: async (event, data) => {
      console.log("slot message", event.session, JSON.stringify(data));
      ctx.toast(event, { text: "Hello from the slot" });
    },
  });
});

/**
 * The slot page. It runs in its own page with `window.ghostex` (the slot bridge) already set;
 * it has no network beyond Ghostex's own slot routes, so keep everything inline.
 * @param {string} session
 */
function helloPage(session) {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; height: 100%; background: transparent; }
  body { display: flex; align-items: center; gap: 8px; padding: 0 8px;
         font: 12px var(--font, system-ui); color: var(--muted); }
  button { font: inherit; color: var(--foreground); background: transparent;
           border: 1px solid var(--border); border-radius: 999px; padding: 3px 10px; cursor: pointer; }
  button:hover { border-color: var(--accent); }
</style>
</head>
<body>
  <span>Slot for ${escapeHtml(session)}</span>
  <button id="say">Say hello</button>
  <button id="fill">Fill the draft</button>
<script>
  function applyTheme(theme) {
    var root = document.documentElement.style;
    root.setProperty("--font", theme.font);
    root.setProperty("--foreground", theme.foreground);
    root.setProperty("--muted", theme.muted);
    root.setProperty("--border", theme.border);
    root.setProperty("--accent", theme.accent);
  }
  applyTheme(ghostex.theme);
  ghostex.onTheme(applyTheme);
  document.getElementById("say").onclick = function () { ghostex.send({ type: "hello" }); };
  document.getElementById("fill").onclick = function () { ghostex.setDraft("Hello from my extension"); };
</script>
</body>
</html>`;
}

/** @param {string} text */
function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
