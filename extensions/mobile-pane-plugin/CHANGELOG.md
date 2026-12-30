# Changelog

## [0.10.2] - {PR_MERGE_DATE}

- Pane texts that were in Indonesian are now in English: **In use by <project>**, **Show beside**, and **Close slot**.
- A failed device-id lookup is no longer cached, so a phone that was offline when first asked can still be matched to its other transports later.
- Locks are per device: two projects can use two different emulators or Simulators at the same time, as before 0.10.0. The same device stays exclusive to one project, and a project can still hold at most two devices.
- A device another project holds stays in the device menu, marked **In use by <project>** and not clickable, including in a side-by-side slot.

## [0.10.1] - {PR_MERGE_DATE}

- A Wi-Fi phone whose mDNS name carries a ` (2)` suffix (a Bonjour name collision) showed in the device list but was disabled and could not be clicked: parsing `adb devices -l` split the serial on the space, so its state read as `(2)._adb-tls-connect._tcp` instead of `device`. Serials with spaces are now parsed whole, mDNS discovery and Wi-Fi name matching handle the suffix, and Run accepts such serials.

## [0.10.0] - {PR_MERGE_DATE}

- A project can use two devices at once, shown side by side with their own buttons: automatically when the project holds two, or with **Show beside** in the device menu.
- Turns between projects: two projects can use different physical phones at the same time, emulators and Simulators are used by one project at a time, and a third device for a project is refused. A phone connected over USB and Wi-Fi, or listed both by IP address and by its mDNS name, counts as one device and is shown once. Locks end on `release` or after 3 minutes without an action; a third device is refused, not queued.
- A device another project holds stays in the device menu, marked **In use by <project>**, and cannot be picked.
- Run keeps a job, log, Stop and hot reload per device, so two devices can run at once, and an app still running keeps its device lock. The Run panel is hidden while two devices are showing. Run works on Android phones and emulators only; it cannot run on an iOS Simulator yet.
- Agent actions without `device` use the device your project already holds, or the only free one. A name matching several devices is now an error, and `release` works for a disconnected device.
- **Restart adb** is always at the bottom of **Devices**, asks to confirm when it would disconnect a device or a Run, and holds other adb calls until the new server answers so they no longer race the restart.
- Agent `tap`, `swipe`, `type`, `key`, `install` and `launch` no longer hang after a `cd` out of the project folder: the agent session keeps its own device lock. A device busy with another project now fails after 60 seconds by default (was 10 minutes; `wait` still raises it), and adb, `simctl` and serve-sim calls that stop answering fail with a timeout message.

## [0.9.12] - {PR_MERGE_DATE}

- The agent `swipe` crash from assigning to a `const` (patched only in the installed copy) is now fixed in `src/` too, so reinstalling does not bring it back. Note: on Ghostex 14.3.0 the view only starts its server in Classic; in Ghostex Flow the server never starts (Ghostex bug, not this extension).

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
