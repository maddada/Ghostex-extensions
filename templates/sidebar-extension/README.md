# Sidebar Extension

This template puts native content in the Ghostex sidebar: its own sidebar mode (a
top-row button that swaps the whole list, like Bots) and a Today section above
your projects. Ghostex draws the panel with its own rows, menus and tooltips, so
it looks like Ghostex in both themes. Needs Ghostex 11.8 or newer.

People can also keep the mode on screen next to their projects: a right-click on
its button at the top offers Show Below Projects, which splits the sidebar with
your panel under the Projects list (a line to drag between them, a title that
folds it). Opening a session from your panel keeps the panel in view, so a
list of things waiting on someone works as a jump list. Nothing in the manifest
changes for this; every sidebar mode can be moved there (Ghostex newer than
13.7).

## How it works

- `panel.json` is the first panel document
  (`schemas/ghostex-sidebar-panel.schema.json`). The v1 blocks are rows,
  checklist, map, progress, text, buttons and empty.
- An editable checklist needs no code: Ghostex applies the user's ticks, adds,
  renames and deletes itself, saves them, and tells the extension.
- The optional server (`src/server.mjs`) runs while the extension is on. Ghostex
  gives it `GHOSTEX_API_URL` and `GHOSTEX_API_TOKEN`, which reach the extension
  API for this extension only:

  | Call | Does |
  | --- | --- |
  | `GET /api/ext/v1/panel` | The panel and its revision |
  | `PUT /api/ext/v1/panel` `{document, baseRevision?}` | Replaces the panel |
  | `PATCH /api/ext/v1/panel` `{blocks?, removeBlocks?, title?, tabs?, badge?, baseRevision?}` | Replaces blocks by id, removes blocks, sets or clears the mode button's badge |
  | `GET /api/ext/v1/projects` | Your projects (needs `projects.read`) |
  | `GET /api/ext/v1/sessions?project=` | Your sessions and what they are doing (needs `sessions.read`); `pendingQuestionCount` and `awaitingApproval` say which wait on a question or an approval, without the question's text |
  | `GET /api/ext/v1/events` | Server-sent events: `panelChanged`, `checklistEdited`, `panelAction`, `projectsChanged`, `sessionsChanged` |

  A tap on an `extension` action also arrives as `POST /ghostex/panel-action`
  on your server, with the event as the body and your own token as
  `Authorization: Bearer …`, so you can handle taps without following events.

  `badge` puts a count or a dot on your mode button, like the Inbox bell's:
  `{"count": 3}` shows 3 (over 99 shows 99+, 0 shows nothing), `{}` shows a
  dot, `"tone": "urgent"` makes it red, and `null` removes it. Only the running
  server sets it, on the sidebar panel of an extension with `sidebar.mode`;
  never put it in `panel.json`. It goes away when the extension stops or is
  removed, and doesn't show while your mode is open. Ghostex 13.7.0 and older
  refuse a panel that has `badge` (and have no `pendingQuestionCount` or
  `awaitingApproval`), so leave it out when talking to them.

  Add `surface=sidePanel` (and `session=<projectId>:<sessionId>` for a
  per-session side panel) to the panel calls for a side panel view.
- From a shell inside the server's process, `ghostex extensions panel
  get|set|patch|events <id>` wraps the same calls. Only the extension's own
  process changes its panel; agents and scripts can read it and follow its
  events.

A panel that only shows its own JSON needs no server: drop `server` from the
manifest.

## Start a new extension

1. From the repository root, run
   `node tooling/new-extension.mjs sidebar <your-kebab-case-id>`.
2. Replace the generated manifest metadata and `icon.svg`.
3. Edit `panel.json` and check it with
   `node tooling/validate.mjs --panel extensions/<id>/panel.json`.
4. Develop the server in `src/server.mjs`, then reproduce `dist/` with
   `cp src/server.mjs dist/server.mjs`.
5. Run `node tooling/validate.mjs`.

## Permissions

- `projects.read`: read your project names and folders, to draw the map.
- `sessions.open`: open a project when you click it in the panel.

The server process itself is unsandboxed and is disclosed during installation.

## Agent skill

`skill` in the manifest points at a folder with a `SKILL.md` (here `skill/`),
named after the extension. When someone installs the extension, Ghostex 11.8 and
newer ask whether to install that skill for their coding agents too; it goes
where Ghostex's own skills go, an update refreshes it, and uninstalling the
extension removes it. Ghostex never replaces a skill of the same name that the
user already has, so pick a name that is yours. Delete `skill` from the manifest
if your extension has no skill.
