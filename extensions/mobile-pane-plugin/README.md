# Mobile Emulators

A Ghostex view that mirrors and controls Android phones, Android emulators and iOS
Simulators: live screen in a device frame, touch, keyboard and input methods, clipboard both
ways, start and stop emulators and simulators, a latency bench, and a CLI plus skill so coding
agents can look at the screen and drive it.

Pick a device in the toolbar, or start one from **Devices**. Two devices can be shown side by
side (see [Two devices and taking turns](#two-devices-and-taking-turns)). The HUD shows fps, server → paint
latency (p50/p95) and bitrate. Android phones and emulators stream through scrcpy-server (H.264);
emulators started from **Devices** stream raw frames over the emulator's gRPC (smoother, about
60 fps); iOS Simulators stream through serve-sim.

| Do | How |
|---|---|
| Tap / drag | Click / drag on the screen |
| Scroll | Mouse wheel or trackpad |
| Type | Click the screen, then type; Enter, Backspace, arrows, Tab, Esc work |
| Paste | Cmd+V (puts the text on the device clipboard and pastes it) |
| Copy, cut, select all, undo | Cmd+C / X / A / Z on the device; what the device copies lands on the Mac clipboard |
| Pinch / rotate with two fingers | Option+drag (a second finger mirrors yours around the screen center) |
| Input methods | Japanese, Chinese, the emoji picker and dictation work while the screen has focus |
| Back (Android) | Right click, or ◁ |
| Home / Recents / Rotate | ○ / ▢ / ⟳ (iOS Home is a swipe up from the bottom edge, so it also leaves the App Switcher; Rotate on a phone with auto-rotate on locks the next orientation and turns auto-rotate off) |
| Device frame | **Frame** toggles our bezel. Streams never include an emulator skin or Simulator.app bezel (emulators run without a window and only the screen is captured), so every device gets the same style of frame: iPhone, iPad or Android. |
| Measure latency | **Bench** (in ⋯): opens a test page on the device (Chrome on Android, Safari on iOS) and taps it 20 times; the status line shows input → screen p50/p95. The page comes from a separate one-page listener that the phone reaches through `adb reverse`; both are removed when the bench ends (or after two minutes). On a fresh emulator, dismiss Chrome's first-run screens once. |
| Connect a phone over Wi-Fi | **Devices** › Android phones over Wi-Fi, with Wireless debugging on in the phone's Developer options and both on the same Wi-Fi. **Pair with QR** shows the QR to scan from *Pair device with QR code*; **Pair with code** takes the 6-digit code of a phone showing *Pair device with pairing code* (or its IP address & port typed by hand). Paired phones get **Connect**; one connected from here reconnects by itself when it drops while it is still on the network. **Restart adb** at the bottom of **Devices** is always there for Android devices that go missing; it asks to confirm when a restart would disconnect a device or an active Run. If pairing or connecting says *No route to host* on a Mac, turn on System Settings › Privacy & Security › Local Network for Ghostex and for Android Studio: adb runs with the permission of whichever app started it. |
| Start / stop an emulator or simulator | **Devices** in the toolbar. Emulators run without a window (`-no-window`) and keep running after the view closes; stop them from the same list. Their output goes to `$GHOSTEX_EXTENSION_DATA_DIR/emulator-<avd>.log`. |
| Shut down emulators when a project is done | Off by default; a switch in **Devices**. When on, an emulator or Simulator that **Devices** started here is shut down after an agent's `release`, when a Run ends, or when its device lock goes stale (3 minutes without an agent action), unless another project waits for it or someone used it in the pane in the last 3 minutes (a pane showing it counts as use). Devices you started yourself and real phones are never shut down. |
| Run a project | **Run** in the toolbar › pick project folder › flavor or `.vscode/launch.json` preset › **Run**. Hot reload / restart for Flutter debug, **Stop**, automatic Java / fvm resolution, and installing missing pinned Flutter SDKs. Each project has its own Run, and a project keeps one job per device: running one project or device never stops another's. Android phones and emulators only; Run cannot target an iOS Simulator yet. |

## Two devices and taking turns

A project is a git repository (all its worktrees count as one; outside git, the folder).
Agent actions that change a device (`tap`, `swipe`, `type`, `key`, `install`, `launch`) and the
Run panel lock it for their project:

- A project can hold up to two devices. A third is refused.
- Physical phones can be shared out: while one project holds a phone, another project can use a
  different phone. The same phone over USB and Wi-Fi, or listed both by IP address and by its
  mDNS name, counts as one device and is shown once.
- Emulators and Simulators take turns: while a project holds one, other projects wait whatever
  device they ask for, and one cannot be taken while another project holds any device.
- A busy device makes an agent wait 60 seconds (`"wait"` raises it, up to 600) and Run up to
  10 minutes.
- A lock ends with the agent's `release`, when a Run ends, or after 3 minutes without an action.
  An app still running from the Run panel keeps it.
- Manual taps in the view take no lock, and `adb` or `flutter run` outside the plugin ignore it.

In the view:

- When your project holds two devices, both appear side by side, each with its own buttons. Or
  choose **Tampilkan di samping** on a second device in the device menu; **Tutup slot** closes
  one, and the pair is remembered. While the project holds both, the view goes back to two.
- A device another project holds is not shown; the device menu lists it as **Dipakai
  <project>** and it cannot be picked.
- With two devices showing, the Run panel, the ⋯ menu and the status strip are hidden. Close a
  slot to get them back.
- The Run panel keeps one job, log, **Stop** and hot reload per device: start a run on one
  device, switch to the other and start another.

## For coding agents

The bundled `mobile-pane` skill tells agents how to use the CLI. It runs in the agent's own
process, so the view does not need to be open:

    node ~/.local/share/ghostex/extensions/installed/mobile-pane-plugin/dist/agent-cli.mjs help
    … screenshot '{"device":"iPhone 17"}'
    … ui '{"device":"emulator-5554"}'
    … tap '{"device":"emulator-5554","x":0.36,"y":0.26}'

Screenshots go to `~/.local/share/ghostex/extensions/data/mobile-pane-plugin/screenshots/`.
`launch` asks Ghostex to show the pane beside the agent's chat with `ghostex extensions open`, so
the user gets Ghostex's usual Open prompt unless they let agents open pages without asking.
`ghostex extensions message` is not used: Ghostex only delivers it to sidebar extensions.

## Files

- `src/server.mjs`: HTTP + WebSocket server (`/devices`, `/locks`, `/video`, `/run/*`, `/stats`, the Bench listener).
- `src/android.mjs`: adb discovery and the scrcpy-server v5.0.1 session.
  `node src/android.mjs [serial]` is a smoke check against a running device.
- `src/wifi.mjs`: wireless debugging: mDNS discovery (macOS `dns-sd` plus `adb mdns`), QR and code pairing, connect and reconnect.
- `src/public/qr.js`: minimal QR encoder for the pairing QR. `node scripts/check-qr.mjs` decodes its output with macOS CoreImage.
- `src/ws.mjs`: minimal WebSocket server.
- `src/public/index.html`, `src/public/viewer-worker.js`: the viewer; `src/public/touchtest.html`: the Bench page.
- `src/device-lock.mjs`: the per-device locks and turn rules (`node scripts/lock-check.mjs`).
- `src/agent-actions.mjs`, `src/agent-cli.mjs`: the agent actions and their CLI; `skill/SKILL.md`: the agent skill.
- `src/emulator-grpc.mjs`: emulator gRPC video (discovery file, minimal protobuf over `node:http2`).
- `src/ios.mjs`: simctl list/boot/shutdown, the serve-sim helper, avcC → Annex-B relay.
  `node src/ios.mjs` self-checks the Annex-B conversion.
- `src/public/control.js`: scrcpy control messages and serve-sim HID messages.
- `src/project.mjs`: project detection (Flutter / Android Gradle), variants listing via Gradle init script, toolchain resolution (Java, fvm, Android SDK), and recent projects. `node src/project.mjs --self-check`
  checks the flavor and launch.json parsers.
- `src/mobile-pane-variants.gradle`: Gradle init script that prints each installable variant (AGP 7+).
- `src/runner.mjs`: process runner for Gradle and Flutter (`flutter run --machine`), log streaming, stop, hot reload and restart.
- `src/public/run.js`: Run drawer UI for project selection, build variants/presets, controls, and streaming log view.
- `src/vendor/scrcpy-server-v5.0.1.jar`: from the official scrcpy v5.0.1 release
  (Apache-2.0), sha256 `764eb6f79811d5211fe9df341120882ba9994c7a61b897d7bf3fb662e53bc536`.

## Build

`dist/` is what Ghostex runs and is committed. `scripts/build.mjs` copies `src/`, adds the
pinned runtime packages (serve-sim's `dist`, `ws`) under `dist/vendor/node_modules/`, checks the
scrcpy-server SHA-256 and refuses symlinks (`.npmrc` turns off npm's bin symlinks, which Ghostex
refuses in local extensions):

    npm ci --ignore-scripts
    npm run build

Checks: `node src/android.mjs` (scrcpy smoke test against a running device),
`node src/ios.mjs` (avcC → Annex-B self-check) and `node scripts/check-qr.mjs` (pairing QR decodes).

## Install locally

Settings > Extensions, or in your own terminal:

    ghostex extensions install-local /path/to/mobile-pane-plugin

After reinstalling, quit Ghostex (Cmd+Q) and reopen it if the view says the site
can't be reached.

## Requirements

- Node.js 22 or newer on gxserver's PATH (or in nvm, Herd, fnm, Volta or Homebrew).
- Android SDK platform-tools (`adb`) under `ANDROID_HOME`, `ANDROID_SDK_ROOT`, or Android
  Studio's default folder (`~/Library/Android/sdk` on macOS, `~/Android/Sdk` on Linux); the
  `emulator` package and at least one AVD for the Devices panel.
- Run panel: a JDK 17+ for Gradle (`JAVA_HOME`, Android Studio's bundled JBR, Homebrew's or
  `/Library/Java` JDKs on macOS, `/usr/lib/jvm` on Linux), and Flutter or fvm for Flutter projects.
- iOS: an Apple Silicon Mac with Xcode (tested with Xcode 27.2, iOS 27.2 runtime).

### What works where

| | macOS | Linux | Windows |
|---|---|---|---|
| Android phones over USB, Android emulators (view, touch, keys, clipboard, rotate) | yes | yes (tested on Arch with an API 35 emulator) | not supported (`start.sh`, POSIX paths) |
| Emulator fast path over gRPC | yes | yes (discovery file in `$XDG_RUNTIME_DIR/avd/running`) | no |
| AVDs that avdmanager created under `$XDG_CONFIG_HOME/.android/avd` | n/a | yes (passed to the emulator as `ANDROID_AVD_HOME`) | no |
| Wi-Fi pairing: QR, code, connect | yes (Bonjour `dns-sd` plus `adb mdns`) | yes through `adb mdns` only; type the IP address and port when the phone isn't found | no |
| iOS Simulators | yes | no (needs Xcode) | no |
| Run panel (Gradle, Flutter) | yes | yes | no |

## Permissions and what runs

- `exec`: the extension's server is an unsandboxed Node process (started through
  `dist/start.sh`) that runs the developer tools listed below.
- `network`: it listens on 127.0.0.1, talks to Android phones on your local network for
  Wi-Fi pairing (`adb pair` / `adb connect`), and `fvm install` downloads a Flutter SDK when you
  ask the Run panel to install a pinned version.

The server listens on 127.0.0.1 only. It answers only requests whose Host is `127.0.0.1:<port>`
or `localhost:<port>`; WebSocket and POST requests must come from the extension's own page
(other origins get 403) and carry a random key the server writes into that page at each launch.
It runs:

- `adb` (devices, `push` of scrcpy-server to `/data/local/tmp`, `forward`, `reverse` for Bench
  only while it runs, `install`, `shell input`, `uiautomator dump`, `screencap`, `pair`,
  `connect`, `mdns services`, and `kill-server` when you press **Restart adb**) and `emulator`
  (list, start, `emu kill`, `emu rotate`). Emulators started here enable gRPC with token auth on 127.0.0.1.
- `xcrun simctl` (list, boot, shutdown, screenshot, pbcopy, openurl, install, launch) and the
  bundled serve-sim helper, which listens on 127.0.0.1:3100+. The helper is detached: it keeps
  running after the view and Ghostex close, so the next view connects at once. Stopping the
  Simulator from **Devices** stops its helper; a Simulator shut down elsewhere leaves its helper
  running until you log out (or `pkill -f serve-sim`).
- `dns-sd` (macOS only) to find phones with Wireless debugging on.
- `git rev-parse --git-common-dir` in a project folder, to tell which project holds a device lock.
- Run panel: the project's `gradlew` (with an init script that lists installable variants, then
  `install<Variant>`), `flutter run --machine`, `fvm install <version>` (downloads that Flutter
  SDK into fvm's cache), then `adb shell am force-stop` / `monkey` / `logcat` for the app.
  These get Ghostex's environment without its `GHOSTEX_*` variables, so a project's build
  scripts never see the extension's Ghostex token.

It writes screenshots, bench results, viewer stats, device locks, recent Run projects and
emulator logs to `GHOSTEX_EXTENSION_DATA_DIR`.

Bundled third-party code (in `dist/vendor/`):

| Component | Version | License | Source |
|---|---|---|---|
| scrcpy-server | 5.0.1 | Apache-2.0 | GitHub release asset, sha256 `764eb6f7…bc536` (checked by the build) |
| serve-sim (dist only) | 0.1.49 | Apache-2.0 | npm, pinned in package-lock.json |
| ws | from serve-sim's lockfile | MIT | npm |

Build: `npm ci --ignore-scripts && npm run build`.
