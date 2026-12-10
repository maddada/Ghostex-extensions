# Changelog

## [0.9.9] - {PR_MERGE_DATE}

- Say the extension's scope (`project`): it works on the project on screen, so newer Ghostex keeps its launcher in the work area header.

## [0.9.8] - {PR_MERGE_DATE}

- Initial release.
- Mirror and control Android phones and emulators (scrcpy-server 5.0.1, H.264) and iOS Simulators
  (serve-sim 0.1.49) in a device frame that fits the pane and follows rotation. Emulators started
  from **Devices** stream raw frames over the emulator's gRPC (about 60 fps).
- Touch, drag, wheel, Option+drag pinch, keyboard and input methods, editing shortcuts, and the
  device clipboard both ways.
- Device switcher: running devices with **Stop**, start Android emulators (headless, Quick Boot) and
  iOS Simulators, and Android phones over Wi-Fi (pair with a QR or a 6-digit code, connect, reconnect).
- **Run** panel: pick a Flutter or Android Gradle project (the session's project by default), select
  flavors or `.vscode/launch.json` presets, run on the selected Android device, live logs, Stop, Hot
  reload / restart for Flutter debug builds, and install a pinned Flutter SDK with fvm. Each project
  has its own Run.
- Agent CLI and `mobile-pane` skill: devices, screenshot, ui, tap, swipe, type, key, install, launch,
  release, with one lock per device so agents of different projects take turns.
- Optional: shut down emulators started here when a project is done with them (off by default).
- Bench: input → screen latency on the device itself.
