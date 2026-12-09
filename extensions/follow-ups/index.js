// @ts-check
/// <reference path="./ghostex.d.ts" />

// Follow-ups: after each finished agent reply, ask the user's Quick tasks model for three short
// next messages and show them as chips in a slot above the chat box. A chip only fills the draft
// (ghostex.setDraft); nothing is ever sent. The chips go away once the user sends a message in that
// chat (their own or a chip's), and the × hides follow-ups for that chat from then on.

const gx = require("ghostex");

/** How much of the reply goes to the model: its end, where the agent says what's left. */
const REPLY_CHARS = 6000;
const SUGGESTIONS = 3;
const MAX_SUGGESTION_CHARS = 120;

/**
 * One chat's follow-ups, kept in the extension's storage under `session:<ref>`.
 * @typedef {{ items: string[], hidden: boolean }} SessionState
 */

module.exports = gx.defineExtension((ctx) => {
  /** @type {Map<string, SessionState>} what render reads; storage is loaded into it on first use */
  const states = new Map();
  /** @type {Set<string>} sessions whose stored state is being read */
  const loading = new Set();
  /** @type {Map<string, number>} the newest reply per session, so a slow answer never wins over a newer one */
  const latest = new Map();

  const storageKey = (/** @type {string} */ session) => `session:${session}`;

  /** @param {string} session */
  async function load(session) {
    const known = states.get(session);
    if (known) return known;
    const stored = /** @type {Partial<SessionState> | null | undefined} */ (await ctx.storage.get(storageKey(session)));
    const state = {
      items: Array.isArray(stored?.items) ? stored.items.filter((item) => typeof item === "string") : [],
      hidden: stored?.hidden === true,
    };
    // A reply may have set newer state while storage was read.
    if (!states.has(session)) states.set(session, state);
    return /** @type {SessionState} */ (states.get(session));
  }

  /**
   * @param {string} session
   * @param {SessionState} state
   */
  async function save(session, state) {
    states.set(session, state);
    ctx.slots.refresh(session);
    // A chat with nothing to show and nothing hidden keeps no entry.
    await ctx.storage.set(storageKey(session), state.items.length > 0 || state.hidden ? state : null);
  }

  ctx.on("reply.done", async ({ session, reply }) => {
    const state = await load(session);
    if (state.hidden) return;
    const turn = (latest.get(session) || 0) + 1;
    latest.set(session, turn);

    // The old chips answer the previous reply; take them away while the new ones come.
    if (state.items.length > 0) await save(session, { ...state, items: [] });

    const text = String(reply || "").trim();
    if (!text) return;

    let items;
    try {
      items = parseSuggestions(await ctx.ai.quick(followUpPrompt(text)));
    } catch (error) {
      console.warn("no follow-ups", session, error instanceof Error ? error.message : String(error));
      return;
    }
    const now = states.get(session);
    if (latest.get(session) !== turn || !now || now.hidden) return;
    await save(session, { ...now, items });
  });

  // Once the user sends a message the chips no longer answer the latest reply; the next reply.done
  // brings new ones.
  ctx.on("message.sent", async ({ session }) => {
    latest.set(session, (latest.get(session) || 0) + 1);
    const state = await load(session);
    if (state.items.length > 0) await save(session, { ...state, items: [] });
  });

  ctx.addSlot({
    id: "followups",
    /** @param {string} session */
    render: (session) => {
      const state = states.get(session);
      if (!state) {
        // Not read from storage yet: show nothing now, and draw again once it is.
        if (!loading.has(session)) {
          loading.add(session);
          load(session).then(
            (loaded) => {
              loading.delete(session);
              if (loaded.items.length > 0 && !loaded.hidden) ctx.slots.refresh(session);
            },
            (error) => {
              loading.delete(session);
              console.warn("could not read follow-ups", session, error instanceof Error ? error.message : String(error));
            },
          );
        }
        return null;
      }
      if (state.hidden || state.items.length === 0) return null;
      return { html: slotPage(state.items) };
    },
    /**
     * @param {import("ghostex").SlotMessageEvent} event
     * @param {unknown} data
     */
    onMessage: async (event, data) => {
      if (isHideMessage(data)) {
        await save(event.session, { items: [], hidden: true });
      }
    },
  });
});

/** @param {unknown} data */
function isHideMessage(data) {
  return typeof data === "object" && data !== null && /** @type {{type?: unknown}} */ (data).type === "hide";
}

/** @param {string} reply */
function followUpPrompt(reply) {
  const excerpt = reply.length > REPLY_CHARS ? `…${reply.slice(-REPLY_CHARS)}` : reply;
  return [
    "A developer is chatting with an AI coding agent. Below is the agent's latest reply.",
    `Suggest ${SUGGESTIONS} short messages the developer is likely to send next: specific to this reply, each a request or question to the agent, under 60 characters, in the reply's language.`,
    "Answer with a JSON array of strings and nothing else.",
    "",
    "The agent's reply:",
    "<<<",
    excerpt,
    ">>>",
  ].join("\n");
}

/**
 * The model's suggestions: a JSON array when it gave one, otherwise one per line, without bullets,
 * numbers or quotes. At most three, each at most 120 characters, no repeats.
 * @param {string} answer
 * @returns {string[]}
 */
function parseSuggestions(answer) {
  const text = String(answer || "");
  /** @type {unknown[]} */
  let raw = [];
  const array = /\[[\s\S]*\]/.exec(text);
  if (array) {
    try {
      const parsed = JSON.parse(array[0]);
      if (Array.isArray(parsed)) raw = parsed;
    } catch {
      raw = [];
    }
  }
  if (raw.length === 0) raw = text.split("\n");

  /** @type {string[]} */
  const items = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    let item = entry
      .trim()
      .replace(/^(?:[-*•]|\d+[.)])\s*/, "")
      .replace(/^["'“]+|["'”,]+$/g, "")
      .trim();
    if (!item || item.startsWith("```")) continue;
    if (item.length > MAX_SUGGESTION_CHARS) item = `${item.slice(0, MAX_SUGGESTION_CHARS - 1).trimEnd()}…`;
    if (!items.includes(item)) items.push(item);
    if (items.length === SUGGESTIONS) break;
  }
  return items;
}

/**
 * The slot: one row of chips and an × at the end, in the chat's own colours. The suggestions go in
 * as JSON and become text nodes, so nothing in them is read as HTML.
 * @param {string[]} items
 */
function slotPage(items) {
  const data = JSON.stringify(items).replace(/</g, "\\u003c");
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  :root { color-scheme: dark light; }
  html, body { margin: 0; height: 100%; overflow: hidden; background: transparent; }
  body { display: flex; align-items: center; gap: 6px; padding: 0 4px; box-sizing: border-box;
         font: 12px/1 var(--font, system-ui, sans-serif); color: var(--foreground, #e8e8e8); }
  .chips { display: flex; gap: 6px; flex: 1; min-width: 0; overflow-x: auto; scrollbar-width: none; }
  .chips::-webkit-scrollbar { display: none; }
  .chip { flex: 0 1 auto; min-width: 0; max-width: 320px; height: 28px; padding: 0 12px;
          border: 1px solid var(--border, #333); border-radius: 999px; background: transparent;
          color: inherit; font: inherit; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
          cursor: pointer; }
  .chip:hover { border-color: var(--accent, #7aa2f7);
                background: color-mix(in srgb, var(--accent, #7aa2f7) 12%, transparent); }
  .chip:focus-visible, .hide:focus-visible { outline: 3px solid color-mix(in srgb, var(--accent, #7aa2f7) 20%, transparent);
                                             border-color: var(--accent, #7aa2f7); }
  .hide { flex: none; width: 24px; height: 24px; padding: 0; border: 1px solid transparent; border-radius: 999px;
          background: transparent; color: var(--muted, #888); font: 16px/1 var(--font, system-ui, sans-serif);
          cursor: pointer; }
  .hide:hover { color: var(--foreground, #e8e8e8); }
</style>
</head>
<body>
  <div class="chips" role="list" aria-label="Follow-ups"></div>
  <button class="hide" type="button" aria-label="Hide follow-ups in this chat" title="Hide follow-ups in this chat">×</button>
<script>
  (function () {
    var items = ${data};
    var bridge = window.ghostex;
    function applyTheme(theme) {
      if (!theme) return;
      var root = document.documentElement.style;
      root.setProperty("--font", theme.font);
      root.setProperty("--foreground", theme.foreground);
      root.setProperty("--muted", theme.muted);
      root.setProperty("--border", theme.border);
      root.setProperty("--accent", theme.accent);
      root.colorScheme = theme.dark ? "dark" : "light";
    }
    applyTheme(bridge.theme);
    bridge.onTheme(applyTheme);
    var chips = document.querySelector(".chips");
    items.forEach(function (text) {
      var chip = document.createElement("button");
      chip.type = "button";
      chip.className = "chip";
      chip.setAttribute("role", "listitem");
      chip.textContent = text;
      chip.title = text;
      chip.addEventListener("click", function () { bridge.setDraft(text); });
      chips.appendChild(chip);
    });
    document.querySelector(".hide").addEventListener("click", function () { bridge.send({ type: "hide" }); });
  })();
</script>
</body>
</html>`;
}
