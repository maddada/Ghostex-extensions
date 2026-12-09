// Types for the built-in `ghostex` module of script extensions (`"kind": "script"`).
//
// gxserver runs a script extension's `main` file in its own QuickJS engine. The code gets this
// module and nothing else: no files, no network, no processes, and `require` reaches only files
// inside the extension's own folder. Copy this file next to your `index.js` so your editor checks
// it (`// @ts-check` at the top of the file turns the checks on).

declare module "ghostex" {
  /** A session, as `<projectId>:<sessionId>`. */
  export type SessionRef = string;

  /** The chat box's draft as the clicking client saw it. Empty without `composer.read`. */
  export interface Draft {
    text: string;
    /** The caret, in UTF-16 code units. */
    caret: number;
    /** Bumped on every edit; a replace is applied only while it is unchanged (otherwise Ghostex asks first). */
    revision: number;
  }

  /**
   * A click on an action row, or its key. Pass it back to `composer.*` and `toast` to answer that
   * click; they only work while the handler runs (or until the Promise it returned settles).
   */
  export interface ActionEvent {
    session: SessionRef;
    draft: Draft;
  }

  /**
   * A message a slot page sent with `ghostex.send(data)`: `session` is the chat the slot is drawn in
   * and `draft` that chat's draft. Answer it like an action click (`composer.*`, `toast`).
   */
  export interface SlotMessageEvent {
    session: SessionRef;
    draft: Draft;
  }

  /** What `ctx.session` tells you about a session (`chat.read`). */
  export interface SessionInfo {
    title: string;
    agent: string;
    project: string;
    /** The agent's last finished reply, as text; empty when there is none yet. */
    lastReply: string;
  }

  /** After each finished agent turn (`chat.read`). */
  export interface ReplyDoneEvent {
    session: SessionRef;
    reply: string;
  }

  /** When a message is sent in a chat (`chat.read`). */
  export interface MessageSentEvent {
    session: SessionRef;
    /** The message as sent. */
    text: string;
  }

  export interface ActionHandler {
    /** An id from `contributes.actions` in the manifest; any other id is refused. */
    id: string;
    /** At most 30 seconds. A throw becomes a toast with its message. */
    run(event: ActionEvent): void | Promise<void>;
  }

  export interface SlotRender {
    /** The page, served by gxserver with the slot bridge (`window.ghostex`) injected first in `<head>`. */
    html: string;
    /** Height in points, 24 to 320; the manifest's `height` when absent. */
    height?: number;
  }

  export interface SlotHandler {
    /** An id from `contributes.slots` in the manifest; any other id is refused. */
    id: string;
    /**
     * The slot for one session, or null to show none. Ghostex calls it for every session in the
     * sidebar (not only the chat that is open), again when a session's title or agent changes, and
     * on `ctx.slots.refresh()`: once for the session given, or once per session without one. It
     * always gets a session. Return the slot, or a Promise of it: a plain return (or a Promise that
     * settles) within 50 ms shows at once; a slower Promise shows when it settles; a plain return
     * that takes longer than 50 ms is stopped and counts as a failure. Read what you need from
     * memory here, and load storage outside render (then call `ctx.slots.refresh(session)`).
     */
    render(session: SessionRef): SlotRender | null | Promise<SlotRender | null>;
    /** A message the slot page sent with `ghostex.send(data)`. At most 30 seconds. */
    onMessage?(event: SlotMessageEvent, data: unknown): void | Promise<void>;
  }

  export interface ToastOptions {
    text: string;
    /** Adds Undo, which puts the draft back as it was before this answer. */
    undo?: boolean;
  }

  export interface Context {
    addAction(handler: ActionHandler): void;
    addSlot(handler: SlotHandler): void;

    composer: {
      /** Replaces the whole draft of the chat that sent `event` (`composer.write`). Undoable. */
      replace(event: ActionEvent | SlotMessageEvent, text: string): void;
      /** Inserts at the caret of the chat that sent `event` (`composer.write`). */
      insert(event: ActionEvent | SlotMessageEvent, text: string): void;
    };

    /** Shows a toast on the client that sent `event`. */
    toast(event: ActionEvent | SlotMessageEvent, options: ToastOptions): void;

    ai: {
      /** One answer from the user's Quick tasks model (`ai.quick`). Fails with a readable error when Quick tasks are Off. */
      quick(prompt: string): Promise<string>;
    };

    /** The session's title, agent, project and last reply (`chat.read`). */
    session(session: SessionRef): Promise<SessionInfo>;

    /** After each finished agent turn (`chat.read`). */
    on(event: "reply.done", handler: (event: ReplyDoneEvent) => void | Promise<void>): void;
    /**
     * When a message is sent in a chat: the user's, from any of their devices, or one another
     * agent sends there (`chat.read`).
     */
    on(event: "message.sent", handler: (event: MessageSentEvent) => void | Promise<void>): void;

    slots: {
      /** Re-runs render for that session (or every session) and reloads the pages whose HTML changed. */
      refresh(session?: SessionRef): void;
    };

    /**
     * This extension's own storage, kept across restarts. Values are JSON (at most 256 KB each,
     * 2 MB in all). Both calls return a Promise that is already settled (the store is read and
     * written at once), so `await` them like any other call. A folder run with
     * `ghostex extensions dev` keeps its storage in memory until it stops.
     */
    storage: {
      get(key: string): Promise<unknown>;
      set(key: string, value: unknown): Promise<void>;
    };
  }

  /** Your setup function runs once when the extension starts; register handlers in it. */
  export function defineExtension(setup: (ctx: Context) => void | Promise<void>): unknown;
}

/** `console.log` and friends go to `ghostex extensions logs <id>`. */
declare const console: {
  log(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
};

declare const module: { exports: unknown };
declare function require(name: "ghostex"): typeof import("ghostex");
declare function require(path: string): unknown;

/**
 * The bridge gxserver injects into every slot page, before your own scripts run.
 * Declared here for slot pages written in TypeScript; plain HTML pages use it as `window.ghostex`.
 */
interface GhostexSlotTheme {
  dark: boolean;
  accent: string;
  background: string;
  foreground: string;
  muted: string;
  border: string;
  font: string;
}

interface GhostexSlotBridge {
  /** Sends `data` to the slot's `onMessage`; resolves with Ghostex's answer. */
  send(data: unknown): Promise<{ ok: boolean; effects?: unknown[]; message?: string }>;
  /** Replaces the chat box's draft with `text` (`composer.write`). Never sends it. */
  setDraft(text: string): Promise<{ ok: boolean; effects?: unknown[]; message?: string }>;
  /** The chat's colours and font, set before the page loads. */
  readonly theme: GhostexSlotTheme;
  /** Calls `listener` whenever the theme changes. */
  onTheme(listener: (theme: GhostexSlotTheme) => void): void;
  /** Asks for a new height, 24 to 320 points. */
  resize(height: number): void;
}
