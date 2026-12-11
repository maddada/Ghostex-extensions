# Follow-ups

After each reply from your coding agent, Follow-ups suggests three short next
messages in a row above the chat box. Needs a Ghostex with chat extensions.

## Using it

- **Click a suggestion** to put it in your draft. It is never sent for you:
  change it or send it as it is.
- **The ×** at the end of the row hides follow-ups in that chat from then on.
  Other chats keep theirs.
- Once you send a message in that chat, the suggestions go; when the agent
  finishes its next reply, new ones come.

Suggestions come from your **Quick tasks** model (Settings), one short answer
per finished reply. When Quick tasks are Off, no suggestions show.

Follow-ups show on the desktop and the phone. The web build doesn't show them.

## Permissions

- `chat.read`: knows when the agent finished a reply, and reads that reply to
  suggest what to say next.
- `ai.quick`: one answer from your Quick tasks model per finished reply.
- `composer.write`: a click on a suggestion fills your draft.

Follow-ups keeps each chat's current suggestions, and whether you hid them, in
its own storage. It has no access to your files, the network or other programs.

## Development

`index.js` is the whole extension; there is no build step. Run it in place with
`ghostex extensions dev extensions/follow-ups` and follow its log with
`ghostex extensions logs follow-ups`. `ghostex.d.ts` describes the API.
