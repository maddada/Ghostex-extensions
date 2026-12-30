---
name: mobile-pane
description: See and drive the Android device/emulator or iOS Simulator shown in Ghostex's Mobile Emulators view - take a screenshot, read the on-screen elements, tap, swipe, type, press keys, install and launch an app - to check UI changes in a mobile app you are working on.
---

# Mobile Emulators: look at and drive a phone from an agent

Mobile Emulators is a Ghostex extension. Run its agent CLI from your shell:

    node "${GHOSTEX_HOME:-$HOME/.local/share/ghostex}/extensions/installed/mobile-pane-plugin/dist/agent-cli.mjs" <action> '<json>'

It prints a JSON answer. On an error it prints `{"error": "..."}` and exits with status 1.
It works even when the Mobile Emulators view is closed, as long as a device or simulator is running.

## Actions

| action | data | answer |
|---|---|---|
| `help` | | the action list |
| `devices` | | `[{device, platform, name, state, lock?}]` (`lock` = the project using it) |
| `screenshot` | `{device?}` | `{path}`: a PNG. Read it to see the screen |
| `ui` | `{device?}` | `{elements: [{role, text, x, y, w, h}]}`, where x/y is the center |
| `tap` | `{device?, x, y}` | `{ok}` |
| `swipe` | `{device?, x1, y1, x2, y2, ms?}` | `{ok}` |
| `type` | `{device?, text}` | `{ok}` (types into the focused field; Android accepts ASCII only) |
| `key` | `{device?, key}` | `{ok}` (`home`, `back` on Android only, `recents`, `enter`, `delete`) |
| `install` | `{device?, path}` | `{ok}` (absolute path to an `.apk`, or to a built `.app` for the iOS Simulator) |
| `launch` | `{device?, app}` | `{ok}` (an Android package name or an iOS bundle id) |
| `release` | `{device?}` | `{released: [device ids]}`: call it when you finish testing |

- **Coordinates are 0..1 on both platforms.** `0,0` is the top left and `1,1` is the bottom right of the screen as it is shown now.
- `device` takes an id or part of a name, such as `"emulator-5554"` or `"iPhone 17"`. Leave it out to use the only ready device already held by your project, or, if none, the only ready device not held by another project. If that choice is ambiguous, pass `device` explicitly.
- To start an emulator or simulator, or to connect an Android phone over Wi-Fi, ask the user to use **Devices** in the Mobile Emulators view. A phone on Wi-Fi has an id such as `192.0.2.20:37123` or `adb-<serial>-<id>._adb-tls-connect._tcp`.

## Sharing a device between projects

`tap`, `swipe`, `type`, `key`, `install` and `launch` lock the device for your project (the git repository you run in). Agents of the same project share the lock, and a project can hold up to two devices. Different projects can use different devices at the same time, including emulators and Simulators; the same device is exclusive to one project at a time. If another project holds the requested device, your call **waits** (60 seconds by default, or `"wait": <seconds>` in the JSON, at most 600) and then runs; if the wait runs out you get `{"error": "device <id> is busy: in use by project <name> since <time> …"}`: tell the user, do not retry in a loop. Without `device`, actions prefer the one ready device your project already holds; otherwise they choose the only ready unheld device. If no device is unheld and only one is ready, the action waits on that device's lock. If your project holds multiple devices, multiple unheld devices are ready, or several ready devices are all held by other projects, pass `device` explicitly. Your own session keeps its lock when you `cd` elsewhere, but run the CLI from your project folder so other agents of the project share it. `devices`, `screenshot` and `ui` never wait. The lock frees itself after 3 minutes without an action from its owner.

**When you finish testing, run `release`** so other projects can continue straight away. If the user turned on "Shut down emulators started here" in **Devices**, it may shut down an emulator or Simulator that Mobile Emulators started, when nobody else is waiting for it and nobody used it in the pane in the last few minutes (never a real phone); start it again from **Devices** or ask the user.

## Show the phone to the user

`launch` asks Ghostex to open the Mobile Emulators view beside your chat (the user sees an Open prompt unless they let agents open pages without asking), so run apps through `install` and `launch` rather than `adb install` or `flutter run` directly: the pane opens and the device lock applies. To show the phone without launching, run `ghostex extensions open mobile-pane-plugin` (Ghostex 12.3 or newer).

## Typical loop

1. `ui` finds the element you want, and gives you its center.
2. `tap` that `x`/`y`. Wait about a second for animations to finish.
3. `screenshot`, then read the PNG to check the result.

Prefer `ui` over guessing coordinates from a screenshot.
