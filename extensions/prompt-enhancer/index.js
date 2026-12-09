// @ts-check
/// <reference path="./ghostex.d.ts" />

// Prompt Enhancer: the "Enhance prompt" action (mod+e) rewrites the chat box's draft as a clear,
// specific request to the coding agent, using the user's Quick tasks model. Paths, @mentions,
// Markdown links and URLs must come back exactly as typed; anything the model drops is named in
// the toast, and Undo puts the draft back.

const gx = require("ghostex");

/** How much of the agent's last reply goes along as context. */
const LAST_REPLY_CHARS = 1500;

module.exports = gx.defineExtension((ctx) => {
  ctx.addAction({
    id: "enhance",
    /** @param {import("ghostex").ActionEvent} event */
    run: async (event) => {
      const draft = event.draft.text;
      if (!draft.trim()) {
        ctx.toast(event, { text: "Type a prompt first" });
        return;
      }

      const keep = protectedPieces(draft);
      const context = await sessionContext(ctx, event.session);

      let answer;
      try {
        answer = await ctx.ai.quick(enhancePrompt(draft, keep, context));
      } catch (error) {
        ctx.toast(event, { text: `Couldn't enhance the prompt. ${errorMessage(error)}` });
        return;
      }

      const enhanced = cleanAnswer(answer);
      if (!enhanced) {
        ctx.toast(event, { text: "No rewrite came back. Try again." });
        return;
      }
      if (enhanced === draft.trim()) {
        ctx.toast(event, { text: "Your prompt is already clear" });
        return;
      }

      ctx.composer.replace(event, enhanced);
      const dropped = keep.filter((piece) => !enhanced.includes(piece));
      ctx.toast(event, {
        text: dropped.length === 0 ? "Prompt enhanced" : `Prompt enhanced, but it left out ${listPieces(dropped)}`,
        undo: true,
      });
      if (dropped.length > 0) console.log("dropped", JSON.stringify(dropped));
    },
  });
});

/**
 * The chat's title and the end of the agent's last reply, so the rewrite can tell what "it" or
 * "that" means. A session that can't be read just goes without.
 * @param {import("ghostex").Context} ctx
 * @param {string} session
 */
async function sessionContext(ctx, session) {
  try {
    const info = await ctx.session(session);
    const reply = (info.lastReply || "").trim();
    return {
      title: (info.title || "").trim(),
      lastReply: reply.length > LAST_REPLY_CHARS ? `…${reply.slice(-LAST_REPLY_CHARS)}` : reply,
    };
  } catch (error) {
    console.warn("no session context", errorMessage(error));
    return { title: "", lastReply: "" };
  }
}

/**
 * @param {string} draft
 * @param {string[]} keep
 * @param {{title: string, lastReply: string}} context
 */
function enhancePrompt(draft, keep, context) {
  const lines = [
    "You rewrite a draft message that a developer is about to send to an AI coding agent.",
    "Rewrite it as a clear, specific request: what to do, where, and what done looks like, using only what the draft says or clearly implies.",
    "Keep the author's intent and language. Don't invent requirements, files, names or facts, and don't answer the request yourself.",
    "Keep it short. Use a short list only when the draft asks for several separate things.",
    "Copy every file path, @mention, Markdown link [label](path) and URL exactly as written, character for character.",
  ];
  if (keep.length > 0) {
    lines.push("These must appear in your rewrite exactly as written:");
    for (const piece of keep) lines.push(`- ${piece}`);
  }
  lines.push("Answer with the rewritten message only: no preface, no quotes, no code fence around it.");
  if (context.title || context.lastReply) {
    lines.push("", "Context, only to understand words like \"it\" or \"that\" (don't repeat it):");
    if (context.title) lines.push(`Chat title: ${context.title}`);
    if (context.lastReply) lines.push("The agent's last reply:", "<<<", context.lastReply, ">>>");
  }
  lines.push("", "The draft:", "<<<", draft, ">>>");
  return lines.join("\n");
}

/**
 * What the rewrite must keep exactly: Markdown links, URLs, @mentions and file paths, in the order
 * they appear, each once.
 * @param {string} text
 * @returns {string[]}
 */
function protectedPieces(text) {
  /** @type {string[]} */
  const pieces = [];
  const add = (/** @type {string} */ piece) => {
    if (piece && !pieces.includes(piece)) pieces.push(piece);
  };

  // [label](target): kept whole, then taken out so its label's words aren't read as paths.
  const rest = text.replace(/\[[^\]\n]*\]\([^)\s]+\)/g, (link) => {
    add(link);
    return " ";
  });

  for (const raw of rest.split(/\s+/)) {
    const token = trimWrapping(raw);
    if (!token) continue;
    if (/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(token)) add(token);
    else if (/^@[\w][\w./:-]*$/.test(token)) add(token.replace(/[.:]+$/, ""));
    else if (isPath(token)) add(token);
  }
  return pieces;
}

/**
 * Drops the quotes, brackets, backticks and sentence punctuation around a word, keeping a closing
 * parenthesis that belongs to the word (a URL such as …/Foo_(bar)).
 * @param {string} word
 */
function trimWrapping(word) {
  let token = word.replace(/^[("'`<\[{]+/, "");
  for (;;) {
    const before = token;
    token = token.replace(/[.,;:!?"'`>\]}]+$/, "");
    const opens = (token.match(/\(/g) || []).length;
    const closes = (token.match(/\)/g) || []).length;
    if (token.endsWith(")") && closes > opens) token = token.slice(0, -1);
    if (token === before) return token;
  }
}

/**
 * A file path: one that starts at a root (/, ./, ../, ~/, C:\), a folder path with a file name
 * (src/main.rs) or at least two slashes (apps/desktop/src), or a bare file name with an extension
 * (index.js). "and/or" and "e.g" are not paths.
 * @param {string} token
 */
function isPath(token) {
  if (/^(?:\/|\.{1,2}\/|~\/|[A-Za-z]:\\)\S/.test(token)) return true;
  const slashes = (token.match(/[\\/]/g) || []).length;
  const fileName = /[\w-]{2,}\.[A-Za-z][A-Za-z0-9]{0,9}$/;
  if (slashes >= 2) return /^[\w@.+~-]+(?:[\\/][\w@.+~-]*)+$/.test(token);
  if (slashes === 1) return fileName.test(token) && /^[\w@.+-]+[\\/][\w@.+-]+$/.test(token);
  return /^[\w-]{2,}(?:\.[\w-]+)*\.[A-Za-z][A-Za-z0-9]{0,9}$/.test(token) && /[a-z]/.test(token.split(".").pop() || "");
}

/**
 * The model's answer without a code fence, quote marks or the draft markers wrapped around it.
 * @param {string} answer
 */
function cleanAnswer(answer) {
  let text = String(answer || "").trim();
  const fenced = /^```[\w-]*\n([\s\S]*?)\n```$/.exec(text);
  if (fenced) text = fenced[1].trim();
  if (text.startsWith("<<<") && text.endsWith(">>>")) text = text.slice(3, -3).trim();
  if (/^"[^"]*"$/.test(text) || /^“[^”]*”$/.test(text)) text = text.slice(1, -1).trim();
  return text;
}

/** @param {string[]} pieces */
function listPieces(pieces) {
  const shown = pieces.slice(0, 3).join(", ");
  return pieces.length > 3 ? `${shown} and ${pieces.length - 3} more` : shown;
}

/** @param {unknown} error */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
