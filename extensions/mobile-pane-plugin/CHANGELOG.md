# Changelog

## [0.9.11] - {PR_MERGE_DATE}

- Colors match the current Ghostex dark slate theme: in dark mode the stage, header, status strip
  and Run panel use solid colors measured from the Ghostex window, so the view blends with the host
  instead of showing as a dark neutral box. Views have no Ghostex theme API, so these colors are
  fixed and do not follow later Ghostex theme changes. The floating device and ⋯ menus keep their
  frosted blur over the device.
- In light mode the view background is transparent and the header, menus, Run panel and status strip
  use frosted-glass surfaces, so the host theme behind the view shows through.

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
