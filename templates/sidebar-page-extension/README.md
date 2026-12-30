# Sidebar Page Extension

A sidebar of your own. One HTML page takes the place of Ghostex's project list,
as tall as the sidebar, with the background people chose in Ghostex behind it.

Your icon sits in the sidebar's top row. A click shows your sidebar, and while
it is on, the same button shows the Ghostex icon and goes back. If your page
crashes or hangs, Ghostex's own list comes back by itself.

Want Ghostex to draw the rows for you instead? Use the `sidebar` template.

## Start

1. From the repository root, run
   `node tooling/new-extension.mjs sidebar-page <your-kebab-case-id>`.
2. Open `extensions/<your-id>/sidebar.html` in any browser. Outside Ghostex it
   shows made-up chats, so you can work on the look with nothing but this file.
3. Try it in Ghostex: Settings > Extensions > Installed > Install from folder…, pick
   `extensions/<your-id>` and tick what it may do. It gets nothing you leave
   unticked.
4. To see every change as soon as you save, run
   `ghostex extensions dev extensions/<your-id>` in a terminal outside Ghostex.
   It keeps what you ticked. When you add a permission or a website, install
   from the folder again to tick it.
5. Put your name, title and description in `ghostex-extension.json`, draw your
   `icon.svg`, and run `node tooling/validate.mjs`.

## The manifest

```json
"sidebar": {
  "mode": { "title": "My sidebar", "icon": "icon.svg" },
  "page": "sidebar.html"
},
"allowedHosts": ["https://api.example.com"]
```

- `icon`: a one-colour SVG that uses `currentColor`, so it fits the light and
  the dark look. Without it, or when it can't be drawn, a stand-in shows.
- `allowedHosts`: the only websites your page can reach, 16 at most. Each is
  `https://` and a host, with no path. Leave the list out when you need none.
  People see it before they install.

## What your page can do

`window.ghostex` is there once the `ghostexready` event has fired. Every call
returns a promise. Ask only for the permissions you use: people see each one
before they install, and a call without its permission fails with
`error.code === 'forbidden'`.

| Call | Gives or does | Permission |
| --- | --- | --- |
| `projects()` | Your projects | `projects.read` |
| `sessions()` | Your chats: name, project, what they are doing, whether they wait for you, `isPinned`, `isParked` | `sessions.read` |
| `spaces()`, `openSpace(id)` | Your Spaces with their projects; switches to one | `spaces.read` |
| `inbox()`, `openInbox()` | How many wait in the Inbox, never what they say; opens the Inbox | `inbox.read` |
| `usage()` | How much of each plan is used | `usage.read` |
| `openSession(session)` | Opens a chat | `sessions.open` |
| `startSession({ project, agent })` | Starts a chat; the default agent when you leave `agent` out | `agents.start` |
| `pinSession(session, true)`, `parkSession(session, true)`, `renameSession(session, title)` | Tidies chats; `false` unpins and unparks | `sessions.manage` |
| `on(name, callback)` | Calls you when `projects`, `sessions`, `spaces`, `inbox` or `usage` changes | the one that reads it |
| `context()`, `onContextChange(callback)` | The chat that is open now, in `activeSession`, and the Space in `activeSpaceId` | `sessions.read`, `spaces.read` |

Closing and deleting chats, answering approvals, pairing and permissions stay in
Ghostex. A page can't do them.

## The look

The page has no background unless you set one. Ghostex sets these on `:root` and
keeps them up to date when someone changes the theme:

`--ghostex-text`, `--ghostex-muted`, `--ghostex-hover`, `--ghostex-selected`,
`--ghostex-accent`, `--ghostex-font-size`, and `data-theme="dark"` or `"light"`.

People make the sidebar as narrow as 190 pixels, so let long names end in "…".

## Good to know

- Chat and project names are text from outside. Put them in with `textContent`,
  never `innerHTML`.
- Ship every script, font and picture in your folder. Code from a website isn't
  allowed, even from one on your list.
- The sidebar is always on screen, so draw only when something changed. The
  template does that with `on()`.
- The phone app keeps its own list.
