// One lock per device, so an agent (or the Run panel) of one project does not tap, install or launch
// over another project's test session. The lock is a JSON file in the data dir; agents of the same
// project share it, other projects wait. It frees itself after STALE_MS without an action from the owner.
import { execFile } from "node:child_process";
import { link, mkdir, readFile, readdir, rename, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { deviceLockId, listDevices } from "./android.mjs";

export const STALE_MS = 3 * 60 * 1000;
export const WAIT_S = 10 * 60;
const POLL_MS = 2000;
const WAITER_FRESH_MS = 15000; // a waiter touches its marker every poll; a crashed one stops counting after this
const GATE_STALE_MS = 5000;
const MAX_DEVICES = 2;

const dirOf = (dataDir) => join(dataDir, "locks");
const fileOf = (dataDir, device) => join(dirOf(dataDir), `${String(device).replace(/[^\w.-]/g, "_")}.json`);
const gateOf = (dataDir) => join(dirOf(dataDir), ".gate");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isPhysical = (id) => !/^emulator-\d+$/.test(id) && !/^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i.test(id);
const SWEEPER = { id: "(idle sweep)", name: "idle sweep" };
const isSweeper = (o) => o?.id === SWEEPER.id;

async function deviceIdentity(device) {
  return { id: await deviceLockId(device), serial: device };
}

/**
 * Who is calling: the git repository of `dir`, so every checkout and worktree of one repository counts as one project
 * (the Run panel and an agent inside that repository agree without asking Ghostex). Outside git: `dir` itself.
 */
export async function projectOf(dir = process.cwd(), { session = process.env.GHOSTEX_GLOBAL_SESSION_REF } = {}) {
  const git = await new Promise((resolve) =>
    execFile("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: dir, timeout: 5000 }, (e, out) => resolve(e ? "" : out.trim())));
  const inGit = git.endsWith("/.git");
  const root = inGit ? dirname(git) : dir;
  return { id: root, name: basename(root), inGit, ...(session ? { session } : {}) };
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

async function allFresh(dataDir, stale) {
  const out = [];
  for (const name of await readdir(dirOf(dataDir)).catch(() => [])) {
    if (!name.endsWith(".json")) continue;
    const lock = await readJson(join(dirOf(dataDir), name));
    if (lock?.device && fresh(lock, stale)) out.push(lock);
  }
  return out.sort((a, b) => a.device.localeCompare(b.device));
}

// ponytail: reclaiming a 5 s stale .gate with rmdir can race if a holder stalls >5 s; fine for <10 ms file ops.
async function withGate(dataDir, fn) {
  await mkdir(dirOf(dataDir), { recursive: true });
  const gate = gateOf(dataDir);
  for (;;) {
    try {
      await mkdir(gate);
      break;
    } catch (e) {
      if (e.code === "ENOENT") {
        await mkdir(dirOf(dataDir), { recursive: true });
        continue;
      }
      if (e.code !== "EEXIST") throw e;
      const st = await stat(gate).catch(() => null);
      if (!st) continue;
      if (Date.now() - st.mtimeMs >= GATE_STALE_MS) {
        await rmdir(gate).catch(() => {});
        continue;
      }
      await sleep(10);
    }
  }
  try {
    return await fn();
  } finally {
    await rmdir(gate).catch(() => {});
  }
}

async function writeLock(dataDir, device, data) {
  const path = fileOf(dataDir, device);
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}`;
  await writeFile(tmp, JSON.stringify(data));
  try {
    await rename(tmp, path);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}

/** Is another project waiting for `device`? Waiters leave a marker file next to the lock, so a release in another process sees them. */
async function waiting(dataDir, device) {
  const prefix = `${basename(fileOf(dataDir, device), ".json")}.wait.`;
  for (const name of await readdir(dirOf(dataDir)).catch(() => [])) {
    const st = name.startsWith(prefix) && (await stat(join(dirOf(dataDir), name)).catch(() => null));
    if (st && Date.now() - st.mtimeMs < WAITER_FRESH_MS) return true;
  }
  return false;
}

const fresh = (lock, stale = STALE_MS) => lock && Date.now() - lock.used < stale;

const hasSession = (lock, session) => !!session && (lock?.session === session || (Array.isArray(lock?.sessions) && lock.sessions.includes(session)));

// The session counts too: an agent that `cd`s out of its repository must not wait on its own lock.
// Two different git repos never match on session (protects Run panel and subagents in another repo).
const mine = (lock, owner) =>
  lock?.project?.id === owner.id || (!(lock?.project?.inGit !== false && owner.inGit) && hasSession(lock, owner.session));

function effectiveOwner(locks, owner) {
  const holder =
    !owner.inGit && !locks.some((l) => l.project.id === owner.id)
      ? locks.find((l) => !isSweeper(l.project) && mine(l, owner) && l.project.inGit !== false) ??
        locks.find((l) => !isSweeper(l.project) && mine(l, owner))
      : null;
  return holder ? { ...holder.project, ...(owner.session ? { session: owner.session } : {}) } : owner;
}

/** Creates the lock file complete or not at all: write a temp file, then hard-link it into place (fails if it exists). */
async function create(dataDir, device, owner, since, used = Date.now(), serial = device, run = false) {
  await mkdir(dirOf(dataDir), { recursive: true });
  const path = fileOf(dataDir, device);
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}`;
  const project = { id: owner.id, name: owner.name, ...(owner.inGit !== undefined ? { inGit: owner.inGit } : {}) };
  const sessions = owner.session ? [owner.session] : [];
  await writeFile(tmp, JSON.stringify({ device, serial, project, session: owner.session ?? null, sessions, since, used, ...(run ? { run: true } : {}) }));
  try {
    await link(tmp, path);
    return true;
  } catch (e) {
    if (e.code === "EEXIST") return false;
    throw e;
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

/**
 * Takes or refreshes the device lock for `owner` ({id, name, session?}). While another project holds it, waits
 * (polling) up to `wait` seconds, then throws "device <id> is busy: …". `onWait(lock)` is called when the holder
 * changes; `cancelled()` ends the wait early (returns false). Returns true once held.
 */
export async function acquire(dataDir, device, owner, opts = {}) {
  const { id, serial } = await deviceIdentity(device);
  const marker = `${fileOf(dataDir, id).slice(0, -5)}.wait.${process.pid}.${Math.random().toString(36).slice(2)}`;
  try {
    return await take(dataDir, id, owner, marker, opts, serial);
  } finally {
    await unlink(marker).catch(() => {});
  }
}

async function take(dataDir, device, owner, marker, { wait = WAIT_S, onWait, cancelled, stale = STALE_MS, poll = POLL_MS, run: runLock = false }, serial = device) {
  // NaN would never reach the deadline.
  if (typeof wait !== "number" || !Number.isFinite(wait) || wait < 0) throw new Error("wait must be a number of seconds, 0 or more");
  const limit = Math.min(wait, WAIT_S);
  const deadline = Date.now() + limit * 1000;
  let seen = null;
  for (;;) {
    const attempt = await withGate(dataDir, async () => {
      const locks = await allFresh(dataDir, stale);
      const current = locks.find((l) => l.device === device);
      const now = Date.now();

      if (isSweeper(owner)) {
        if (current && isSweeper(current.project)) {
          await writeLock(dataDir, device, { ...current, serial, used: now });
          return { ok: true };
        }
        if (current) return { busy: current, caller: owner.name };
        await unlink(fileOf(dataDir, device)).catch(() => {});
        if (!(await create(dataDir, device, owner, new Date(now).toISOString(), now, serial))) return { retry: true };
        return { ok: true };
      }

      const effective = effectiveOwner(locks, owner);
      const myLocks = locks.filter((l) => !isSweeper(l.project) && mine(l, effective));
      const otherLocks = locks.filter((l) => !isSweeper(l.project) && !mine(l, effective));

      if (current && !isSweeper(current.project) && mine(current, effective)) {
        const sessions = [...new Set([...(current.sessions ?? []), ...(current.session ? [current.session] : []), ...(effective.session ? [effective.session] : [])])];
        await writeLock(dataDir, device, { ...current, serial, ...(runLock ? { run: true } : {}), session: effective.session ?? current.session ?? null, sessions, used: now });
        for (const other of myLocks) if (other.device !== device) await writeLock(dataDir, other.device, { ...other, used: now });
        return { ok: true };
      }
      if (myLocks.length >= MAX_DEVICES) {
        const held = myLocks.map((l) => l.device).join(", ");
        return { error: `this project already holds ${myLocks.length} devices: ${held}; release one first` };
      }
      if (current) return { busy: current, caller: effective.name };
      if (otherLocks.length && (!isPhysical(device) || otherLocks.some((l) => !isPhysical(l.device)))) {
        const blocker = otherLocks.find((l) => !isPhysical(l.device)) ?? otherLocks[0];
        return { busy: blocker, caller: effective.name };
      }

      await unlink(fileOf(dataDir, device)).catch(() => {});
      if (!(await create(dataDir, device, effective, new Date(now).toISOString(), now, serial, runLock))) return { retry: true };
      for (const other of myLocks) await writeLock(dataDir, other.device, { ...other, used: now });
      return { ok: true };
    });

    if (attempt.ok) return true;
    if (attempt.retry) continue;
    if (attempt.error) throw new Error(attempt.error);
    if (cancelled?.()) return false;
    const { busy: lock, caller } = attempt;
    if (Date.now() >= deadline) {
      const detail = lock.device === device ? `waited ${limit} s` : `holding ${lock.device}; waited ${limit} s`;
      throw new Error(`device ${device} is busy: in use by project ${lock.project.name} since ${lock.since} (${detail}; this call is from ${caller})`);
    }
    await writeFile(marker, ""); // "someone waits": the owner's release keeps the device running
    if (seen !== lock.project.id) onWait?.(lock), (seen = lock.project.id);
    await sleep(Math.min(poll, Math.max(deadline - Date.now(), 0)));
  }
}

/**
 * Frees the lock if `owner`'s project holds it. Without `device`: every lock of that project. Returns the device ids freed.
 * `shutdown(deviceId)`, when given, runs first (still under the lock) unless another project is waiting for the device.
 * ponytail: a caller that arrives during the shutdown itself still finds the device gone; it gets the tool's own error.
 */
export async function refresh(dataDir, device, owner) {
  const { id } = await deviceIdentity(device);
  return withGate(dataDir, async () => {
    const path = fileOf(dataDir, id);
    const lock = await readJson(path);
    if (!mine(lock, owner) || !fresh(lock)) return false;
    await writeLock(dataDir, id, { ...lock, used: Date.now() });
    return true;
  });
}

export async function release(dataDir, owner, device, shutdown, { run: runLock = false } = {}) {
  const identity = device ? await deviceIdentity(device) : null;
  const names = await readdir(dirOf(dataDir)).catch(() => []);
  const freed = [];
  for (const name of names.filter((n) => n.endsWith(".json"))) {
    const path = join(dirOf(dataDir), name);
    const lock = await readJson(path);
    if (!mine(lock, owner) || Boolean(lock?.run) !== runLock || (device && lock.device !== identity.id && lock.serial !== device)) continue;
    if (shutdown && !(await waiting(dataDir, lock.device))) await shutdown(lock.serial ?? lock.device).catch(() => {});
    const removed = await withGate(dataDir, async () => {
      const current = await readJson(path);
      if (!mine(current, owner) || Boolean(current?.run) !== runLock || (device && current.device !== identity.id && current.serial !== device)) return false;
      return unlink(path).then(() => true, () => false);
    });
    if (removed) freed.push(lock.device);
  }
  return freed;
}

/** { <device id>: {project, since, mine?} } for every lock that has not gone stale; `mine` is set when `owner` is given. */
export async function holders(dataDir, owner) {
  const locks = await allFresh(dataDir);
  const effective = owner ? effectiveOwner(locks, owner) : null;
  const out = {};
  const aliases = await Promise.all((await listDevices()).map(async ({ serial }) => [serial, await deviceIdentity(serial)]));
  for (const lock of locks) {
    const holder = {
      project: lock.project.name,
      since: lock.since,
      ...(effective ? { mine: !isSweeper(lock.project) && mine(lock, effective) } : {}),
    };
    out[lock.device] = holder;
    for (const [serial, identity] of aliases) if (identity.id === lock.device) out[serial] = holder;
  }
  return out;
}

/**
 * Shuts down devices whose lock went stale (the owner never released). Takes each stale lock first, so a caller
 * arriving now waits instead of racing the shutdown; `skip(deviceId)` leaves a device alone (e.g. a Run job still on it).
 */
export async function sweep(dataDir, shutdown, skip = () => false) {
  for (const name of await readdir(dirOf(dataDir)).catch(() => [])) {
    const lock = name.endsWith(".json") && (await readJson(join(dirOf(dataDir), name)));
    if (!lock?.device || fresh(lock) || skip(lock.device)) continue;
    if (await acquire(dataDir, lock.serial ?? lock.device, SWEEPER, { wait: 0 }).then(() => true, () => false)) await release(dataDir, SWEEPER, lock.serial ?? lock.device, shutdown);
  }
}
