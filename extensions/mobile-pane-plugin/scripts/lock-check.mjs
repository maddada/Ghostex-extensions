// node scripts/lock-check.mjs: the device lock's rules, against a temp data dir. Exits non-zero on failure.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, unlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquire, holders, refresh, release, sweep } from "../src/device-lock.mjs";

const dir = await mkdtemp(join(tmpdir(), "lock-check-"));
const sdk = join(dir, "sdk");
const adb = join(sdk, "platform-tools", "adb");
await mkdir(join(sdk, "platform-tools"), { recursive: true });
await writeFile(adb, `#!/usr/bin/env node
import { existsSync, writeFileSync } from "node:fs";
const serial = process.argv[2] === "-s" ? process.argv[3] : "";
const marker = ${JSON.stringify(join(dir, "getprop-once"))};
if (serial === "alias-usb" || serial === "alias-wifi") process.stdout.write("PHONE-REAL\\n");
if (serial === "transient" && !existsSync(marker)) { writeFileSync(marker, ""); process.exit(1); }
if (serial === "transient") process.stdout.write("PHONE-REAL\\n");
`);
await chmod(adb, 0o755);
process.env.ANDROID_HOME = sdk;
const A = { id: "/repo/a", name: "a" }, A2 = { ...A, session: "other-agent" }, B = { id: "/repo/b", name: "b" };
const fast = { poll: 20 };

// same project shares the lock, any agent of it
assert.equal(await acquire(dir, "emulator-5554", A, fast), true);
assert.equal(await acquire(dir, "emulator-5554", A2, fast), true);
assert.deepEqual(Object.keys(await holders(dir)), ["emulator-5554"]);
assert.equal((await holders(dir))["emulator-5554"].project, "a");

// another project waits (and is told who), then gets the device once the owner releases
let told = null;
const waiting = acquire(dir, "emulator-5554", B, { ...fast, onWait: (l) => (told = l.project.name) });
await new Promise((r) => setTimeout(r, 100));
assert.equal(told, "a");
assert.deepEqual(await release(dir, B, "emulator-5554"), []); // a non-owner cannot release
assert.deepEqual(await release(dir, A), ["emulator-5554"]);
assert.equal(await waiting, true);
assert.equal((await holders(dir))["emulator-5554"].project, "b");

// a stale lock is taken over
const path = join(dir, "locks", "emulator-5554.json");
const lock = JSON.parse(await readFile(path, "utf8"));
await writeFile(path, JSON.stringify({ ...lock, project: B, used: Date.now() - 4 * 60 * 1000 }));
assert.deepEqual(await holders(dir), {}); // stale locks are not shown
assert.equal(await acquire(dir, "emulator-5554", A, fast), true);
assert.equal((await holders(dir))["emulator-5554"].project, "a");

// a busy device times out with the documented error
await assert.rejects(acquire(dir, "emulator-5554", B, { ...fast, wait: 0.1 }), /^Error: device emulator-5554 is busy: in use by project a since \d{4}-/);

// a cancelled wait gives up quietly
assert.equal(await acquire(dir, "emulator-5554", B, { ...fast, cancelled: () => true }), false);

// an emulator lock blocks another project even on a physical phone; two physical phones can be shared
await assert.rejects(acquire(dir, "192.0.2.20:37123", B, { ...fast, wait: 0.1 }), /^Error: device 192\.0\.2\.20:37123 is busy: in use by project a since \d{4}-/);
await release(dir, A);
assert.equal(await acquire(dir, "192.0.2.10:37123", A, fast), true);
assert.equal(await acquire(dir, "192.0.2.20:37123", B, fast), true);

// ---- shutdown when a project is done (the real stop calls are stubbed) ----------------------------
const down = [];
const stub = async (id) => void down.push(id);
const lockPath = (id) => join(dir, "locks", `${String(id).replace(/[^\w.-]/g, "_")}.json`);
const age = async (id, ms) => writeFile(lockPath(id), JSON.stringify({ ...JSON.parse(await readFile(lockPath(id), "utf8")), used: Date.now() - ms }));
const readLock = async (id) => JSON.parse(await readFile(lockPath(id), "utf8"));

// release with nobody waiting → shutdown
await release(dir, A); // clear the leftovers above
await release(dir, B);
assert.equal(await acquire(dir, "emulator-5554", A, fast), true);
assert.deepEqual(await release(dir, A, "emulator-5554", stub), ["emulator-5554"]);
assert.deepEqual(down.splice(0), ["emulator-5554"]);

// release while another project waits → no shutdown, the waiter takes the device
assert.equal(await acquire(dir, "emulator-5554", A, fast), true);
const next = acquire(dir, "emulator-5554", B, fast);
await new Promise((r) => setTimeout(r, 100));
await release(dir, A, "emulator-5554", stub);
assert.equal(await next, true);
assert.deepEqual(down.splice(0), []);
assert.equal((await holders(dir))["emulator-5554"].project, "b");

// the waiter's marker is gone once it holds the device, so B's own release shuts down
await release(dir, B, "emulator-5554", stub);
assert.deepEqual(down.splice(0), ["emulator-5554"]);

// the real shutdown is off by default, and leaves alone what Mobile Emulators did not start: phones, and emulators started elsewhere
const { getSettings, shutdownFor } = await import("../src/idle-shutdown.mjs");
assert.equal((await getSettings(dir)).shutdownIdle, false);
for (const id of ["192.0.2.20:37123", "adb-SERIAL-C-abc._adb-tls-connect._tcp", "SERIAL-C", "emulator-5590"]) assert.equal(await shutdownFor(dir)(id), undefined);

// a stale lock: the sweep shuts the device down once and clears the lock
assert.equal(await acquire(dir, "emulator-5556", A, fast), true);
await age("emulator-5556", 4 * 60 * 1000);
await sweep(dir, stub, (id) => id === "emulator-5558"); // skip() names a device a Run job still uses
assert.deepEqual(down.splice(0), ["emulator-5556"]);
await sweep(dir, stub);
assert.deepEqual(down.splice(0), []); // nothing left to do

// a fresh lock, a skipped device and a waiter all keep a stale device running
assert.equal(await acquire(dir, "emulator-5556", A, fast), true);
await sweep(dir, stub);
assert.deepEqual(down.splice(0), []); // fresh
await age("emulator-5556", 4 * 60 * 1000);
await sweep(dir, stub, (id) => id === "emulator-5556");
assert.deepEqual(down.splice(0), []); // skipped (running job)
await writeFile(join(dir, "locks", "emulator-5556.wait.1.x"), ""); // a waiter marker
await sweep(dir, stub);
assert.deepEqual(down.splice(0), []); // waiter
assert.equal((await readdir(join(dir, "locks"))).includes("emulator-5556.json"), false); // the lock is freed for the waiter
await unlink(join(dir, "locks", "emulator-5556.wait.1.x"));

// ---- turn-taking rules, 2-device cap, races, heartbeat, sweep exemption, legacy locks ------------
const PH1 = "192.0.2.10:37123", PH2 = "192.0.2.20:37123", PH3 = "SERIAL-C";
const EMU1 = "emulator-5554", EMU2 = "emulator-5556", EMU3 = "emulator-5558";
const SIM1 = "11111111-2222-3333-4444-555555555555";
const C = { id: "/repo/c", name: "c" };
const clear = async () => { await release(dir, A); await release(dir, B); await release(dir, C); };

// Rule table: physical vs physical, physical vs emulator/simulator, emulator/simulator vs any, two phones vs any
await clear();
assert.equal(await acquire(dir, PH1, A, { ...fast, wait: 0 }), true);
assert.equal(await acquire(dir, PH2, B, { ...fast, wait: 0 }), true);
assert.deepEqual(Object.keys(await holders(dir)).sort(), [PH1, PH2]);
await release(dir, B);

await assert.rejects(acquire(dir, PH1, B, { ...fast, wait: 0 }), /device 192\.0\.2\.10:37123 is busy: in use by project a since \d{4}-/);
await assert.rejects(acquire(dir, EMU1, B, { ...fast, wait: 0 }), /device emulator-5554 is busy: in use by project a since \d{4}-.*holding 192\.0\.2\.10:37123/);
await assert.rejects(acquire(dir, SIM1, B, { ...fast, wait: 0 }), /device 11111111-2222-3333-4444-555555555555 is busy: in use by project a since \d{4}-.*holding 192\.0\.2\.10:37123/);

// Waiting on an emulator while another project holds a phone succeeds as soon as the phone is released
const waitEmu = acquire(dir, EMU1, B, fast);
await new Promise((r) => setTimeout(r, 60));
await release(dir, A, PH1);
assert.equal(await waitEmu, true);
assert.equal((await holders(dir))[EMU1].project, "b");
await release(dir, B);

assert.equal(await acquire(dir, EMU1, A, { ...fast, wait: 0 }), true);
for (const dev of [PH2, EMU2, SIM1]) {
  await assert.rejects(acquire(dir, dev, B, { ...fast, wait: 0 }), new RegExp(`device ${dev.replace(/\./g, "\\.")} is busy: in use by project a since \\d{4}-.*holding emulator-5554`));
}
await release(dir, A);

assert.equal(await acquire(dir, SIM1, A, { ...fast, wait: 0 }), true);
for (const dev of [PH2, EMU1]) {
  await assert.rejects(acquire(dir, dev, B, { ...fast, wait: 0 }), new RegExp(`is busy: in use by project a since \\d{4}-.*holding ${SIM1}`));
}
await release(dir, A);

assert.equal(await acquire(dir, PH1, A, { ...fast, wait: 0 }), true);
assert.equal(await acquire(dir, PH2, A, { ...fast, wait: 0 }), true);
for (const dev of [PH1, PH2, EMU1, SIM1]) {
  await assert.rejects(acquire(dir, dev, B, { ...fast, wait: 0 }), /is busy: in use by project a since \d{4}-/);
}
await clear();

// 2-device cap: 3rd device is rejected immediately without waiting; releasing one frees a slot
assert.equal(await acquire(dir, PH1, A, { ...fast, wait: 0 }), true);
assert.equal(await acquire(dir, EMU1, A, { ...fast, wait: 0 }), true);
assert.equal(await acquire(dir, PH1, A, { ...fast, wait: 0 }), true);
assert.equal(await acquire(dir, EMU1, A2, { ...fast, wait: 0 }), true);
const tCap = Date.now();
await assert.rejects(acquire(dir, PH2, A, { ...fast, wait: 10 }), /^Error: this project already holds 2 devices: 192\.0\.2\.10:37123, emulator-5554; release one first$/);
assert.ok(Date.now() - tCap < 500, "3rd device rejection must not wait");
await assert.rejects(acquire(dir, EMU2, A2, { ...fast, wait: 10 }), /^Error: this project already holds 2 devices: 192\.0\.2\.10:37123, emulator-5554; release one first$/);
await release(dir, A, PH1);
assert.equal(await acquire(dir, PH2, A, { ...fast, wait: 0 }), true);
await clear();

// Agent outside git recognized via session writes the 2nd lock under the held git project, not cwd
const Agit = { id: "/repo/a", name: "a", inGit: true, session: "s-git" };
const Aout = { id: "/tmp/out", name: "out", inGit: false, session: "s-git" };
assert.equal(await acquire(dir, PH1, Agit, { ...fast, wait: 0 }), true);
assert.equal(await acquire(dir, PH2, Aout, { ...fast, wait: 0 }), true);
assert.equal((await holders(dir))[PH2].project, "a");
await assert.rejects(acquire(dir, PH3, Aout, { ...fast, wait: 10 }), /^Error: this project already holds 2 devices:/);
await clear();

// Two-project races under the gate mutex
for (let i = 0; i < 10; i++) {
  const res = await Promise.allSettled([acquire(dir, EMU1, A, { ...fast, wait: 0 }), acquire(dir, EMU2, B, { ...fast, wait: 0 })]);
  assert.equal(res.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(res.filter((r) => r.status === "rejected" && /is busy/.test(r.reason.message)).length, 1);
  assert.equal(Object.keys(await holders(dir)).length, 1);
  await clear();
}
for (let i = 0; i < 10; i++) {
  const res = await Promise.allSettled([acquire(dir, PH1, A, { ...fast, wait: 0 }), acquire(dir, EMU1, B, { ...fast, wait: 0 })]);
  assert.equal(res.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(res.filter((r) => r.status === "rejected" && /is busy/.test(r.reason.message)).length, 1);
  assert.equal(Object.keys(await holders(dir)).length, 1);
  await clear();
}
{
  const res = await Promise.allSettled([acquire(dir, PH1, A, { ...fast, wait: 0 }), acquire(dir, PH2, B, { ...fast, wait: 0 })]);
  assert.equal(res.filter((r) => r.status === "fulfilled").length, 2);
  await clear();
}

// Stale .gate directory (>5 s old) is reclaimed instead of wedging acquire
const gate = join(dir, "locks", ".gate");
await mkdir(gate);
const past = new Date(Date.now() - 10_000);
await utimes(gate, past, past);
assert.equal(await acquire(dir, PH1, A, { ...fast, wait: 0 }), true);
await clear();

// heartbeat: refreshing or adding a device refreshes fresh sibling locks only, never stale or other projects'
assert.equal(await acquire(dir, PH1, A, { ...fast, wait: 0 }), true);
assert.equal(await acquire(dir, PH2, A, { ...fast, wait: 0 }), true);
assert.equal(await acquire(dir, PH3, B, { ...fast, wait: 0 }), true);
await age(PH2, 2 * 60 * 1000);
await age(PH3, 2 * 60 * 1000);
const beforePH2 = (await readLock(PH2)).used;
const beforePH3 = (await readLock(PH3)).used;
assert.equal(await acquire(dir, PH1, A, { ...fast, wait: 0 }), true);
assert.ok((await readLock(PH2)).used > beforePH2);
assert.equal((await readLock(PH3)).used, beforePH3);

await age(PH2, 4 * 60 * 1000);
const stalePH2 = (await readLock(PH2)).used;
assert.equal(await acquire(dir, PH1, A, { ...fast, wait: 0 }), true);
assert.equal((await readLock(PH2)).used, stalePH2);

await age(PH1, 2 * 60 * 1000);
const beforePH1 = (await readLock(PH1)).used;
assert.equal(await acquire(dir, PH2, A, { ...fast, wait: 0 }), true);
assert.ok((await readLock(PH1)).used > beforePH1);
await clear();

// Sweep exemption: sweeper is not blocked by another project's emulator, and does not block other devices while sweeping
assert.equal(await acquire(dir, EMU1, A, { ...fast, wait: 0 }), true);
await writeFile(lockPath(EMU2), JSON.stringify({ device: EMU2, project: B, session: null, since: new Date().toISOString(), used: Date.now() - 4 * 60 * 1000 }));
await sweep(dir, stub);
assert.deepEqual(down.splice(0), [EMU2]);
assert.deepEqual(Object.keys(await holders(dir)), [EMU1]);
await clear();

await writeFile(lockPath(EMU2), JSON.stringify({ device: EMU2, project: B, session: null, since: new Date().toISOString(), used: Date.now() - 4 * 60 * 1000 }));
let entered, resume;
const inShutdown = new Promise((r) => (entered = r));
const holdShutdown = new Promise((r) => (resume = r));
const sweeping = sweep(dir, async (id) => {
  down.push(id);
  entered();
  await holdShutdown;
});
await inShutdown;
assert.equal(await acquire(dir, EMU1, A, { ...fast, wait: 0 }), true);
await assert.rejects(acquire(dir, EMU2, A, { ...fast, wait: 0 }), /device emulator-5556 is busy: in use by project idle sweep since \d{4}-/);
resume();
await sweeping;
assert.deepEqual(down.splice(0), [EMU2]);
assert.deepEqual(Object.keys(await holders(dir)), [EMU1]);
await clear();

// Legacy 0.9.12 locks held by two projects simultaneously: each keeps its own device until one releases
const now = Date.now(), since = new Date(now).toISOString();
await writeFile(lockPath(EMU1), JSON.stringify({ device: EMU1, project: { id: "/repo/a", name: "a" }, session: "sa", since, used: now }));
await writeFile(lockPath(EMU2), JSON.stringify({ device: EMU2, project: { id: "/repo/b", name: "b" }, session: "sb", since, used: now }));
assert.equal(await acquire(dir, EMU1, A, { ...fast, wait: 0 }), true);
assert.equal(await acquire(dir, EMU2, B, { ...fast, wait: 0 }), true);
await assert.rejects(acquire(dir, PH1, A, { ...fast, wait: 0 }), /is busy: in use by project b since \d{4}-/);
await assert.rejects(acquire(dir, EMU3, A, { ...fast, wait: 0 }), /is busy: in use by project b since \d{4}-/);
await assert.rejects(acquire(dir, PH1, B, { ...fast, wait: 0 }), /is busy: in use by project a since \d{4}-/);
await assert.rejects(acquire(dir, PH1, C, { ...fast, wait: 0 }), /is busy: in use by project (a|b) since \d{4}-/);
await release(dir, B, EMU2);
await assert.rejects(acquire(dir, EMU2, B, { ...fast, wait: 0 }), /is busy: in use by project a since \d{4}-/);
assert.equal(await acquire(dir, EMU2, A, { ...fast, wait: 0 }), true);
await clear();

// Wi-Fi aliases share the hardware lock id; a failed getprop keeps its first id stable.
const { deviceLockId } = await import("../src/android.mjs");
assert.equal(await deviceLockId("alias-usb"), "PHONE-REAL");
assert.equal(await deviceLockId("alias-wifi"), "PHONE-REAL");
assert.equal(await deviceLockId("transient"), "transient");
assert.equal(await deviceLockId("transient"), "transient");

// A Run heartbeat touches only its own lock; agent release leaves Run locks for Stop to clear.
await clear();
assert.equal(await acquire(dir, PH1, A, { ...fast, wait: 0, run: true }), true);
assert.equal(await acquire(dir, PH2, A, { ...fast, wait: 0 }), true);
await age(PH1, 2 * 60 * 1000);
await age(PH2, 2 * 60 * 1000);
const beforeRun = (await readLock(PH1)).used;
const beforeAgent = (await readLock(PH2)).used;
assert.equal(await refresh(dir, PH1, A), true);
assert.ok((await readLock(PH1)).used > beforeRun);
assert.equal((await readLock(PH2)).used, beforeAgent);
assert.deepEqual(await release(dir, A), [PH2]);
assert.ok(await readLock(PH1));
assert.deepEqual(await release(dir, A, PH1, undefined, { run: true }), [PH1]);

// A disconnected Wi-Fi alias can still release its canonical lock by stored adb serial.
await writeFile(lockPath("PHONE-REAL"), JSON.stringify({ device: "PHONE-REAL", serial: "offline-wifi", project: A, session: null, since, used: Date.now() }));
assert.deepEqual(await release(dir, A, "offline-wifi"), ["PHONE-REAL"]);

console.log("lock-check: ok");
