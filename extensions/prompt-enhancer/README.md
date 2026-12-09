# Prompt Enhancer

Turns a quick, rough draft into a clear request your coding agent can act on,
right in the chat box. Needs a Ghostex with chat extensions.

## Using it

Type your message, then choose **Enhance prompt** from the chat box's
Extensions menu, or press Cmd+E (Ctrl+E on Windows and Linux). The chat box
shows "Enhance prompt…" while it works, then your draft is replaced with the
rewrite. Nothing is sent: read it, change it if you like, and send it yourself.

- **Undo** on the toast puts your draft back exactly as it was.
- **Paths, @mentions, links and URLs stay exactly as you typed them.** If the
  rewrite leaves any out, the toast names them, so you can undo or add them
  back.
- The rewrite uses the chat's title and the agent's last reply only to
  understand words like "it" or "that"; it doesn't add requirements of its own.
- If you edited the draft while the rewrite was on its way, Ghostex asks before
  replacing it.

The rewrite comes from your **Quick tasks** model (Settings). When Quick tasks
are Off, the toast says so and your draft stays as it is.

On the phone, Enhance prompt is in the chat box's Extensions sheet.

## Permissions

- `composer.read`: your draft comes along when you choose Enhance prompt, so it
  can be rewritten.
- `composer.write`: the rewrite replaces your draft (with Undo).
- `ai.quick`: one answer from your Quick tasks model per click.
- `chat.read`: the chat's title and the agent's last reply, as context for the
  rewrite.

Prompt Enhancer runs only when you choose it. It has no access to your files,
the network or other programs.

## Development

`index.js` is the whole extension; there is no build step. Run it in place with
`ghostex extensions dev extensions/prompt-enhancer` and follow its log with
`ghostex extensions logs prompt-enhancer`. `ghostex.d.ts` describes the API.
