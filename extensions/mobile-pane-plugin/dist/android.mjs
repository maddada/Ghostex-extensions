// Android side: SDK discovery, device listing, and a scrcpy-server v5.0.1 video/control session.
import { execFile, spawn } from "node:child_process";
import { access, readFile, open as openFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

// Protocol handling below must match this exact server build (scrcpy refuses other versions).
const SCRCPY_VERSION = "5.0.1";
const LOCAL_JAR = join(dirname(fileURLToPath(import.meta.url)), "vendor", `scrcpy-server-v${SCRCPY_VERSION}.jar`);
const DEVICE_JAR = `/data/local/tmp/mobile-pane-scrcpy-${SCRCPY_VERSION}.jar`;
export const CONTROL_RESET_VIDEO = Buffer.from([17]); // ControlMessage.TYPE_RESET_VIDEO: asks for a new keyframe

/**
 * Where Ghostex keeps this extension's data (GHOSTEX_EXTENSION_DATA_DIR, set for the server); the agent CLI
 * runs in an agent's shell without it, so both fall back to the same folder under Ghostex's home.
 */
export function defaultDataDir() {
  if (process.env.GHOSTEX_EXTENSION_DATA_DIR) return process.env.GHOSTEX_EXTENSION_DATA_DIR;
  const home = process.env.GHOSTEX_HOME || join(homedir(), ".local/share/ghostex");
  return join(home, "extensions/data/mobile-pane-plugin");
}

function execCmd(cmd, args, timeout = 15000, env = undefined) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 16 << 20, env }, (error, stdout, stderr) =>
      resolve({ ok: !error, stdout: String(stdout).trim(), stderr: error?.killed ? `${basename(cmd)} timed out after ${timeout / 1000} s` : String(stderr).trim() }),
    );
  });
}

// Every adb client auto-starts the server when none runs, and the panel, locks, Wi-Fi and Run spawn
// clients constantly — during a restart they must wait below instead of racing the kill/start.
let restarting = null;

export async function run(cmd, args, timeout = 15000, env = undefined) {
  while (restarting && basename(cmd) === "adb") await restarting.catch(() => {});
  return execCmd(cmd, args, timeout, env);
}

export async function waitAdbRestart() {
  while (restarting) await restarting.catch(() => {});
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Parses `adb devices -l` lines; serials may contain spaces (e.g. Bonjour ` (2)` suffixes). */
export function parseAdbDevices(stdout) {
  const lines = String(stdout ?? "").split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith("List of devices attached"));
  const body = start >= 0 ? lines.slice(start + 1) : lines.slice(1);
  const out = [];
  for (const raw of body) {
    const line = raw.trim();
    if (!line || line.startsWith("* ")) continue;
    const m = line.match(/^(.+?)\s+(no permissions(?:\b.*?)?|\S+)((?:\s+[a-z_]+:\S+)*)$/);
    if (!m) continue;
    const [, serial, state, props] = m;
    const rest = props.trim() ? props.trim().split(/\s+/) : [];
    const model = rest.find((r) => r.startsWith("model:"))?.slice(6).replaceAll("_", " ");
    out.push({ serial, state, model: model ?? serial });
  }
  return out;
}

async function usbSerials(adb) {
  const { ok, stdout } = await execCmd(adb, ["devices", "-l"]);
  if (!ok) return [];
  return parseAdbDevices(stdout)
    .filter((d) => d.state === "device")
    .map((d) => d.serial)
    .filter((s) => !s.includes(":") && !s.startsWith("emulator-") && !s.endsWith("._adb-tls-connect._tcp"));
}

function portInUse(port) {
  return new Promise((resolve) => {
    const s = connect(port, "127.0.0.1");
    s.once("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.once("error", () => resolve(false));
  });
}

export async function restartAdbServer() {
  if (restarting) return restarting;
  restarting = (async () => {
    const { adb } = await androidSdk();
    if (!adb) throw new Error("adb not found (set ANDROID_HOME)");
    const before = await usbSerials(adb);
    const port = Number(process.env.ANDROID_ADB_SERVER_PORT) || 5037;
    const cycle = async () => {
      await execCmd(adb, ["kill-server"]); // fails harmlessly when no server runs
      for (const end = Date.now() + 5000; (await portInUse(port)) && Date.now() < end; await sleep(100)) {}
      let error = "";
      for (let i = 0; i < 10; i++) {
        const r = await execCmd(adb, ["start-server"], 30000);
        if (r.ok) return;
        error = r.stderr || r.stdout;
        await sleep(300);
      }
      throw new Error(`adb start-server failed: ${error || "no answer"}`);
    };
    const stillMissing = async () => {
      for (const end = Date.now() + 8000; ; await sleep(500)) {
        const now = await usbSerials(adb);
        const gone = before.filter((s) => !now.includes(s));
        if (!gone.length || Date.now() >= end) return gone;
      }
    };
    await cycle();
    // A server started while the old one was still dying can miss a USB device until the next restart.
    let gone = await stillMissing();
    if (gone.length) {
      await cycle();
      gone = await stillMissing();
    }
    if (gone.length) throw new Error(`adb restarted, but ${gone.join(", ")} did not come back`);
  })();
  try {
    return await restarting;
  } finally {
    restarting = null;
  }
}

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

let sdkCache;
const lockIds = new Map();
export async function androidSdk() {
  if (sdkCache) return sdkCache;
  // Android Studio's default SDK folder: ~/Library/Android/sdk on macOS, ~/Android/Sdk on Linux.
  const roots = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(homedir(), "Library/Android/sdk"), join(homedir(), "Android/Sdk")].filter(Boolean);
  for (const sdk of roots) {
    if (await exists(sdk)) {
      const adb = join(sdk, "platform-tools/adb");
      const emulator = join(sdk, "emulator/emulator");
      return (sdkCache = { sdk, adb: (await exists(adb)) ? adb : null, emulator: (await exists(emulator)) ? emulator : null, emulatorEnv: await emulatorEnv() });
    }
  }
  return { sdk: null, adb: null, emulator: null, emulatorEnv: undefined };
}

/**
 * The emulator looks for AVDs in ANDROID_AVD_HOME, ANDROID_USER_HOME/avd, ANDROID_EMULATOR_HOME/avd or ~/.android/avd,
 * but recent avdmanager / Android Studio builds on Linux create them under $XDG_CONFIG_HOME/.android/avd when
 * XDG_CONFIG_HOME is set, where `emulator -list-avds` does not look. Point it there when that is the only folder with AVDs.
 */
async function emulatorEnv() {
  const env = process.env;
  if (env.ANDROID_AVD_HOME || env.ANDROID_USER_HOME || env.ANDROID_EMULATOR_HOME) return undefined;
  if (await exists(join(homedir(), ".android/avd"))) return undefined;
  const xdg = join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), ".android/avd");
  return (await exists(xdg)) ? { ...env, ANDROID_AVD_HOME: xdg } : undefined;
}

// serial → AVD name of a running emulator; forgotten when the serial leaves `adb devices` (its port can
// be reused by another AVD later).
const avdNames = new Map();

const transportRank = (serial) => (serial.endsWith("._adb-tls-connect._tcp") ? 1 : serial.includes(":") ? 2 : 0);

/**
 * `adb devices -l` → [{ serial, state, model, name, aliases }], one entry per physical device (by
 * ro.serialno), so a phone on USB and Wi-Fi, or as both an IP and an mDNS name, is listed once.
 * `name` is what the pane shows: an emulator's AVD name (the name Devices lists it by, e.g.
 * "Pixel 8 API 35"), otherwise the phone's model.
 */
export async function listDevices() {
  const { adb } = await androidSdk();
  if (!adb) return [];
  const { ok, stdout } = await run(adb, ["devices", "-l"]);
  if (!ok) return [];
  const raw = parseAdbDevices(stdout);
  const ids = await Promise.all(raw.map((d) => (d.state === "device" ? deviceLockId(d.serial) : d.serial)));
  const groups = new Map();
  raw.forEach((d, i) => {
    if (!groups.has(ids[i])) groups.set(ids[i], []);
    groups.get(ids[i]).push(d);
  });
  const grouped = [...groups.values()].map((group) => {
    const best = [...group].sort(
      (a, b) => Number(b.state === "device") - Number(a.state === "device") || transportRank(a.serial) - transportRank(b.serial) || a.serial.localeCompare(b.serial),
    )[0];
    return { ...best, aliases: group.map((d) => d.serial) };
  });
  for (const serial of avdNames.keys()) if (!grouped.some((d) => d.serial === serial)) avdNames.delete(serial);
  await Promise.all(
    grouped
      .filter((d) => d.serial.startsWith("emulator-") && d.state === "device" && !avdNames.has(d.serial))
      .map(async (d) => {
        const name = (await run(adb, ["-s", d.serial, "emu", "avd", "name"])).stdout.split("\n")[0].trim();
        if (name) avdNames.set(d.serial, name);
      }),
  );
  return grouped.map((d) => ({ ...d, name: avdNames.get(d.serial)?.replaceAll("_", " ") ?? d.model }));
}

export async function deviceLockId(serial) {
  if (serial.startsWith("emulator-") || /^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i.test(serial)) return serial;
  if (lockIds.has(serial)) return lockIds.get(serial);
  const { adb } = await androidSdk();
  if (!adb) return serial;
  const result = await run(adb, ["-s", serial, "shell", "getprop", "ro.serialno"], 5000);
  const id = result.ok ? result.stdout.trim() : "";
  if (!id) return serial;
  lockIds.set(serial, id);
  return id;
}

/** Current display rotation 0-3 (quarter turns). Android 10+ reports it in the window manager dump. */
export async function displayRotation(serial) {
  const { adb } = await androidSdk();
  const win = (await run(adb, ["-s", serial, "shell", "dumpsys", "window", "displays"])).stdout.match(/\bmRotation=(\d)/);
  if (win) return Number(win[1]);
  const input = (await run(adb, ["-s", serial, "shell", "dumpsys", "input"])).stdout.match(/SurfaceOrientation: (\d)/); // older Androids
  return Number(input?.[1] ?? 0);
}

/**
 * Turns a phone between portrait and landscape. scrcpy's ROTATE_DEVICE freezes then re-thaws rotation
 * when auto-rotate is on, so nothing happens; then lock the next orientation instead. That switches
 * auto-rotate off on the phone, as rotating by hand on a rotation-locked phone would.
 * Returns false when auto-rotate is off: the caller can use scrcpy's ROTATE_DEVICE.
 */
export async function rotatePhone(serial) {
  const { adb } = await androidSdk();
  const sh = (...args) => run(adb, ["-s", serial, "shell", ...args]);
  if ((await sh("settings", "get", "system", "accelerometer_rotation")).stdout.trim() !== "1") return false;
  const next = String((await displayRotation(serial)) % 2 === 0 ? 1 : 0);
  const locked = await sh("cmd", "window", "user-rotation", "lock", next);
  if (!locked.ok || /Unknown|Error/i.test(locked.stdout)) {
    await sh("settings", "put", "system", "accelerometer_rotation", "0"); // before Android 11
    await sh("settings", "put", "system", "user_rotation", next);
  }
  return true;
}

// ---- emulators (AVDs) -------------------------------------------------------

const booting = new Map(); // avd name → { serial, startedAt, error }
const booted = new Set(); // serials whose sys.boot_completed was 1

/** [{ name, state: "stopped" | "booting" | "running", serial?, bootSeconds?, error? }] */
export async function listAvds() {
  const { adb, emulator, emulatorEnv } = await androidSdk();
  if (!emulator) return [];
  const names = (await run(emulator, ["-list-avds"], 15000, emulatorEnv)).stdout.split("\n").map((s) => s.trim()).filter(Boolean);
  const emulators = (await listDevices()).filter((d) => d.serial.startsWith("emulator-"));
  const running = new Map(); // avd name → device
  await Promise.all(
    emulators.map(async (d) => {
      const name = (await run(adb, ["-s", d.serial, "emu", "avd", "name"])).stdout.split("\n")[0].trim();
      if (name) running.set(name, d);
      if (d.state === "device" && !booted.has(d.serial)) {
        const prop = await run(adb, ["-s", d.serial, "shell", "getprop", "sys.boot_completed"]);
        if (prop.stdout.trim() === "1") booted.add(d.serial);
      }
    }),
  );
  return names.map((name) => {
    const device = running.get(name);
    const boot = booting.get(name);
    if (device && booted.has(device.serial)) {
      if (boot && !boot.bootSeconds) boot.bootSeconds = Math.round((Date.now() - boot.startedAt) / 100) / 10;
      return { name, state: "running", serial: device.serial, bootSeconds: boot?.bootSeconds };
    }
    if (device || (boot && !boot.error)) return { name, state: "booting", serial: device?.serial ?? boot.serial, since: boot?.startedAt };
    return { name, state: "stopped", error: boot?.error };
  });
}

/** Starts an AVD headless (Quick Boot snapshot when present). The emulator outlives this server. */
export async function startAvd(name, logDir) {
  const { emulator, emulatorEnv } = await androidSdk();
  const avds = await listAvds();
  const avd = avds.find((a) => a.name === name); // only names the SDK listed: never pass user text as flags
  if (!avd) throw new Error(`unknown AVD ${name}`);
  if (avd.state !== "stopped") return avd;
  const used = new Set(avds.map((a) => a.serial).filter(Boolean).map((s) => Number(s.split("-")[1])));
  for (const d of await listDevices()) if (d.serial.startsWith("emulator-")) used.add(Number(d.serial.split("-")[1]));
  let port = 5554;
  while (used.has(port)) port += 2; // console/adb port pairs are even/odd
  const serial = `emulator-${port}`;
  const log = await openFile(join(logDir, `emulator-${name}.log`), "w");
  // gRPC (token auth) feeds the fast video path in emulator-grpc.mjs; one gRPC port per console port.
  const grpcPort = 8554 + (port - 5554);
  const child = spawn(emulator, ["-avd", name, "-port", String(port), "-no-window", "-no-audio", "-no-boot-anim", "-gpu", "host", "-grpc", String(grpcPort), "-grpc-use-token"], {
    detached: true,
    stdio: ["ignore", log.fd, log.fd],
    env: emulatorEnv,
  });
  const entry = { serial, startedAt: Date.now(), error: null };
  booting.set(name, entry);
  booted.delete(serial);
  child.on("exit", async (code) => {
    await log.close().catch(() => {});
    if (!booted.has(serial)) {
      const tail = (await readFile(join(logDir, `emulator-${name}.log`), "utf8").catch(() => "")).trim().split("\n").slice(-3).join(" ");
      entry.error = `emulator exited (${code}) before booting: ${tail}`;
    }
  });
  child.unref();
  return { name, state: "booting", serial };
}

export async function stopAvd(serial) {
  if (!/^emulator-\d+$/.test(serial)) throw new Error("not an emulator serial");
  const { adb } = await androidSdk();
  booted.delete(serial);
  for (const [name, b] of booting) if (b.serial === serial) booting.delete(name);
  const r = await run(adb, ["-s", serial, "emu", "kill"]); // saves the Quick Boot snapshot
  if (!r.ok) throw new Error(r.stderr || r.stdout || "emu kill failed");
}

// ---- scrcpy ----------------------------------------------------------------

let localJarMd5;
async function ensureJar(adb, serial) {
  localJarMd5 ??= createHash("md5").update(await readFile(LOCAL_JAR)).digest("hex");
  const remote = await run(adb, ["-s", serial, "shell", "md5sum", DEVICE_JAR]);
  if (remote.ok && remote.stdout.startsWith(localJarMd5)) return; // already there: skip the ~700 KB push
  const push = await run(adb, ["-s", serial, "push", LOCAL_JAR, DEVICE_JAR], 60000);
  if (!push.ok) throw new Error(`adb push failed: ${push.stderr || push.stdout}`);
}

/** Byte queue that avoids re-concatenating the whole backlog on every chunk. */
export class ByteQueue {
  chunks = [];
  length = 0;
  push(chunk) {
    this.chunks.push(chunk);
    this.length += chunk.length;
  }
  take(n) {
    if (this.length < n) return null;
    let out;
    const first = this.chunks[0];
    if (first.length >= n) {
      out = first.subarray(0, n);
      if (first.length === n) this.chunks.shift();
      else this.chunks[0] = first.subarray(n);
    } else {
      out = Buffer.allocUnsafe(n);
      let off = 0;
      while (off < n) {
        const c = this.chunks[0];
        const k = Math.min(c.length, n - off);
        c.copy(out, off, 0, k);
        off += k;
        if (k === c.length) this.chunks.shift();
        else this.chunks[0] = c.subarray(k);
      }
    }
    this.length -= n;
    return out;
  }
}

function connectOnce(port) {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => resolve(socket));
    socket.once("error", reject);
  });
}

/** With an adb forward, connect() succeeds before the device listens; the dummy byte proves it does. */
async function connectVideo(port, deadline) {
  while (Date.now() < deadline) {
    const socket = await connectOnce(port).catch(() => null);
    if (socket) {
      const first = await new Promise((resolve) => {
        socket.once("data", (d) => resolve(d));
        socket.once("close", () => resolve(null));
        socket.once("error", () => resolve(null));
      });
      if (first) {
        socket.removeAllListeners();
        return { socket, rest: first.subarray(1) }; // drop the dummy byte
      }
      socket.destroy();
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("scrcpy server did not accept the video connection");
}

/**
 * Starts scrcpy-server on `serial` and streams H.264.
 * callbacks: onSession({ width, height, deviceName }), onPacket({ config, key, data }), onClose(error?)
 */
export async function startScrcpy(serial, { maxSize = 0, maxFps = 60, bitRate = 8_000_000, video: withVideo = true } = {}, callbacks) {
  const { adb } = await androidSdk();
  if (!adb) throw new Error("adb not found (set ANDROID_HOME)");
  await ensureJar(adb, serial);

  const scid = (randomBytes(4).readUInt32BE(0) & 0x7fffffff).toString(16).padStart(8, "0");
  const fwd = await run(adb, ["-s", serial, "forward", "tcp:0", `localabstract:scrcpy_${scid}`]);
  const port = Number.parseInt(fwd.stdout, 10);
  if (!fwd.ok || !port) throw new Error(`adb forward failed: ${fwd.stderr || fwd.stdout}`);

  const params = [
    `scid=${scid}`, "log_level=info", "tunnel_forward=true", "audio=false", "control=true", "cleanup=true", "clipboard_autosync=true",
    // video=false: input only, for when frames come from elsewhere (emulator gRPC).
    ...(withVideo ? ["video_codec=h264", `max_fps=${maxFps}`, `video_bit_rate=${bitRate}`, ...(maxSize > 0 ? [`max_size=${maxSize}`] : [])] : ["video=false"]),
  ];
  await waitAdbRestart();
  const server = spawn(adb, ["-s", serial, "shell", `CLASSPATH=${DEVICE_JAR}`, "app_process", "/", "com.genymobile.scrcpy.Server", SCRCPY_VERSION, ...params], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverLog = "";
  const log = (d) => (serverLog = (serverLog + d).slice(-4000));
  server.stdout.on("data", log);
  server.stderr.on("data", log);

  let closed = false;
  let video, control, firstBytes;
  const close = (error) => {
    if (closed) return;
    closed = true;
    video?.destroy();
    control?.destroy();
    server.kill();
    run(adb, ["-s", serial, "forward", "--remove", `tcp:${port}`]);
    callbacks.onClose?.(error);
  };
  server.on("exit", (code) => close(code ? new Error(`scrcpy server exited (${code}): ${serverLog.trim().split("\n").pop()}`) : undefined));

  try {
    if (withVideo) {
      ({ socket: video, rest: firstBytes } = await connectVideo(port, Date.now() + 10000));
      control = await connectOnce(port); // sockets must open in order: video, then control
    } else {
      ({ socket: control, rest: firstBytes } = await connectVideo(port, Date.now() + 10000)); // control is the first socket: it gets the dummy byte
    }
  } catch (error) {
    close(error);
    throw new Error(`${error.message}. Server log: ${serverLog.trim()}`);
  }
  control.setNoDelay(true);
  // Device messages (DeviceMessageWriter, v5.0.1): 0 clipboard [u32 len][utf8], 1 clipboard ack [u64],
  // 2 UHID output [u16 id][u16 size][data]. With clipboard_autosync the device sends its clipboard on change.
  // Without video, the control socket is the first one and starts with the 64-byte device name.
  const cq = new ByteQueue();
  let skip = withVideo ? 0 : 64;
  let msgType = null, need = null;
  const readDeviceMessages = () => {
    for (;;) {
      if (skip) {
        if (!cq.take(skip)) return;
        skip = 0;
      }
      if (msgType === null) {
        const t = cq.take(1);
        if (!t) return;
        msgType = t[0];
      }
      if (msgType === 0) {
        if (need === null) {
          const l = cq.take(4);
          if (!l) return;
          need = l.readUInt32BE(0);
        }
        const text = cq.take(need);
        if (!text) return;
        callbacks.onClipboard?.(text.toString("utf8"));
      } else if (msgType === 1) {
        if (!cq.take(8)) return;
      } else if (msgType === 2) {
        if (need === null) {
          const h = cq.take(4);
          if (!h) return;
          need = h.readUInt16BE(2);
        }
        if (!cq.take(need)) return;
      } else {
        return close(new Error(`unknown device message ${msgType}`));
      }
      msgType = need = null;
    }
  };
  control.on("data", (c) => {
    cq.push(c);
    readDeviceMessages();
  });
  if (!withVideo && firstBytes?.length) cq.push(firstBytes);
  control.on("error", () => close());
  if (!withVideo) {
    control.on("close", () => close());
    return { deviceName: () => null, sendControl: (buf) => !closed && control.write(buf), close: () => close() };
  }
  video.setNoDelay(true);

  // Stream: device name (64) → codec id (4) → [session packet | media packet]*
  const q = new ByteQueue();
  let deviceName = null;
  let codecSeen = false;
  let header = null;
  const pump = () => {
    if (deviceName === null) {
      const b = q.take(64);
      if (!b) return;
      deviceName = b.toString("utf8").replace(/\0.*$/s, "");
    }
    if (!codecSeen) {
      const b = q.take(4);
      if (!b) return;
      if (b.readUInt32BE(0) !== 0x68323634) return close(new Error("unexpected video codec"));
      codecSeen = true;
    }
    for (;;) {
      if (!header) {
        header = q.take(12);
        if (!header) return;
        if (header[0] & 0x80) {
          callbacks.onSession?.({ width: header.readUInt32BE(4), height: header.readUInt32BE(8), deviceName });
          header = null;
          continue;
        }
      }
      const size = header.readUInt32BE(8);
      const data = q.take(size);
      if (!data) return;
      const flags = header[0];
      header = null;
      callbacks.onPacket({ config: !!(flags & 0x40), key: !!(flags & 0x20), data });
    }
  };
  if (firstBytes.length) q.push(firstBytes);
  video.on("data", (chunk) => {
    q.push(chunk);
    pump();
  });
  video.on("close", () => close());
  video.on("error", () => close());
  pump();

  return {
    deviceName: () => deviceName,
    sendControl: (buf) => !closed && control.write(buf),
    close: () => close(),
  };
}

// Smoke check against a real device: node src/android.mjs [serial]
// Stream starts, config + keyframes arrive, and RESET_VIDEO yields a new keyframe.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const serial = process.argv[2] ?? (await listDevices()).find((d) => d.state === "device")?.serial;
  if (!serial) throw new Error("no adb device");
  const seen = { session: null, config: 0, key: 0, packets: 0, bytes: 0 };
  const t0 = Date.now();
  const session = await startScrcpy(serial, { maxSize: 1280 }, {
    onSession: (s) => (seen.session = s),
    onPacket: (p) => {
      seen.packets++;
      seen.bytes += p.data.length;
      if (p.config) seen.config++;
      if (p.key) seen.key++;
    },
    onClose: (e) => e && console.error("closed:", e.message),
  });
  console.log("started in", Date.now() - t0, "ms");
  setTimeout(() => session.sendControl(CONTROL_RESET_VIDEO), 1500);
  setTimeout(() => {
    session.close();
    console.log(seen);
    console.assert(seen.session?.width > 0, "no session packet");
    console.assert(seen.config >= 1 && seen.key >= 2, "expected config + keyframe, and a second keyframe after RESET_VIDEO");
    process.exit(seen.session && seen.config && seen.key >= 2 ? 0 : 1);
  }, 3000);
}
