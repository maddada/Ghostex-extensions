// "Shut down emulators when a project is done": the setting, and what a shutdown means for each device kind.
// The setting lives in the data dir (not the view's localStorage) because the agent CLI and the server both read it.
// Off by default. When on, only emulators and Simulators that Mobile Emulators itself started are shut down, and
// never one somebody used in the viewer (input, or a pane showing it) in the last few minutes.
import { mkdir, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { androidSdk, run, stopAvd } from "./android.mjs";
import { shutdownSim } from "./ios.mjs";
import { STALE_MS } from "./device-lock.mjs";

const file = (dataDir) => join(dataDir, "settings.json");
const startedFile = (dataDir) => join(dataDir, "started.json");
const usedFile = (dataDir, id) => join(dataDir, "used", String(id).replace(/[^\w.-]/g, "_"));

export async function getSettings(dataDir) {
  return { shutdownIdle: false, ...JSON.parse(await readFile(file(dataDir), "utf8").catch(() => "{}")) };
}

export async function saveSettings(dataDir, { shutdownIdle }) {
  if (typeof shutdownIdle !== "boolean") throw new Error("shutdownIdle must be true or false");
  const next = { ...(await getSettings(dataDir)), shutdownIdle };
  await mkdir(dataDir, { recursive: true });
  await writeFile(file(dataDir), JSON.stringify(next));
  return next;
}

// ---- devices Mobile Emulators started: { <serial or udid>: <AVD name or "ios"> } -----------------------

async function started(dataDir) {
  return JSON.parse(await readFile(startedFile(dataDir), "utf8").catch(() => "{}"));
}

async function writeStarted(dataDir, map) {
  await mkdir(dataDir, { recursive: true });
  await writeFile(startedFile(dataDir), JSON.stringify(map));
}

/** Remembers that Devices › Start launched this device (`name`: the AVD, so a later emulator on the same port is not mistaken for it). */
export async function markStarted(dataDir, id, name) {
  await writeStarted(dataDir, { ...(await started(dataDir)), [id]: name });
}

export async function forgetStarted(dataDir, id) {
  const map = await started(dataDir);
  if (!(id in map)) return;
  delete map[id];
  await writeStarted(dataDir, map);
}

// ---- recent use in the viewer -------------------------------------------------------------------

const lastMark = new Map();

/** The viewer had input for (or is showing) `id`: written at most every 10 s per device, read by every process. */
export async function markUsed(dataDir, id) {
  if (Date.now() - (lastMark.get(id) ?? 0) < 10000) return;
  lastMark.set(id, Date.now());
  const path = usedFile(dataDir, id);
  const now = new Date();
  await utimes(path, now, now).catch(async () => {
    await mkdir(join(dataDir, "used"), { recursive: true });
    await writeFile(path, "");
  });
}

async function recentlyUsed(dataDir, id) {
  const st = await stat(usedFile(dataDir, id)).catch(() => null);
  return Boolean(st) && Date.now() - st.mtimeMs < STALE_MS;
}

/**
 * The shutdown `release` and `sweep` call: an Android emulator (`emulator-5554`) or iOS Simulator (a UUID) that
 * Mobile Emulators started and nobody used in the viewer lately. Real phones, USB or Wi-Fi, are never touched.
 */
export function shutdownFor(dataDir) {
  return async (id) => {
    const name = (await started(dataDir))[id];
    if (!name || (await recentlyUsed(dataDir, id))) return;
    if (/^emulator-\d+$/.test(id)) {
      const { adb } = await androidSdk();
      const running = (await run(adb, ["-s", id, "emu", "avd", "name"])).stdout.split("\n")[0].trim();
      if (running !== name) return forgetStarted(dataDir, id); // another emulator took the port since
      await stopAvd(id);
    } else if (/^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i.test(id)) {
      await shutdownSim(id);
    } else {
      return;
    }
    await forgetStarted(dataDir, id);
  };
}

/** `shutdownFor(dataDir)` when the setting is on, else undefined (what `release` takes). */
export async function shutdownIfOn(dataDir) {
  return (await getSettings(dataDir)).shutdownIdle ? shutdownFor(dataDir) : undefined;
}
