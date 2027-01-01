// Run panel: pick a Flutter or Android project folder, choose a variant or preset, build and run it on
// the device selected in the pane, and watch the build output. The server runs the job; this is the view.
// State comes from POST /run/* and GET /run/state?since=<seq> (polled like the Devices panel).

const ACTIVE_PHASES = new Set(["building", "launching", "running", "stopping"]);
const END_PHASES = new Set(["stopped", "failed"]);

const text = (value) => String(value ?? "");
const errorText = (error) => String(error?.message ?? error);

async function getJson(path) {
  const response = await fetch(path);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? response.statusText);
  return data;
}

async function postJson(path, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? response.statusText);
  return data;
}

const splitArgs = (value) => (text(value).trim() ? text(value).trim().split(/\s+/) : []);
const joinArgs = (args) => (Array.isArray(args) ? args.join(" ") : "");

// Ghostex injects window.ghostex from its load-end handler, after module scripts run.
const BRIDGE_GRACE_MS = 1500;
const BRIDGE_POLL_MS = 25;
const BRIDGE_HARD_CAP_MS = 6000;

function waitForBridge() {
  if (window.ghostex?.__bridgeVersion === 1) return Promise.resolve(window.ghostex);
  return new Promise((resolve) => {
    let timer = null;
    let deadline = Date.now() + BRIDGE_HARD_CAP_MS;
    const settle = (bridge) => {
      if (timer !== null) clearTimeout(timer);
      window.removeEventListener("load", startGrace);
      resolve(bridge);
    };
    const look = () => {
      const bridge = window.ghostex?.__bridgeVersion === 1 ? window.ghostex : null;
      if (bridge || Date.now() >= deadline) return settle(bridge);
      timer = setTimeout(look, BRIDGE_POLL_MS);
    };
    function startGrace() {
      deadline = Math.min(deadline, Date.now() + BRIDGE_GRACE_MS);
    }
    if (document.readyState === "complete") startGrace();
    else window.addEventListener("load", startGrace, { once: true });
    look();
  });
}

const readContextPath = (ctx) => text(ctx?.project?.path).trim() || null;

export function initRun({ getTarget, getPanePath }) {
  const $ = (id) => document.getElementById(id);
  const panel = $("runPanel");
  const toggle = $("runToggle");

  if (!panel || !toggle) return;

  // ---- state -------------------------------------------------------------------
  let project = null; // Project from POST /run/variants
  let variants = null; // Variants shape from POST /run/variants
  let recents = [];
  let suggestedPath = null;
  let recentsLoaded = false;
  let contextPath = null;
  let bridgePromise = null;
  let bridgeSubscribed = false;
  let autoOpening = false;
  let editingPath = false;
  let rememberedPath = null;
  try { rememberedPath = text(sessionStorage.getItem("mobile-pane.customProject")).trim() || null; } catch {}
  let pickedByHand = Boolean(rememberedPath);

  let job = null; // Run state's job
  let activeTargetKey = null;
  let lastJobId = null;
  let viewSerial = null;
  let since = 0;
  let pollTimer = null;
  let pollInFlight = false;
  let openToken = 0;
  let opening = false;
  let collapsed = false;
  try { collapsed = localStorage.getItem("mobile-pane.runCollapsed") === "1"; } catch {}
  const refreshedInstallJobs = new Set(); // install jobs whose project has been re-read

  const isActive = (j) => Boolean(j) && ACTIVE_PHASES.has(j.phase);
  const selectedTarget = () => activeTargetKey == null ? getTarget?.() ?? null : getTarget?.(activeTargetKey) ?? null;
  const androidTarget = () => {
    const target = selectedTarget();
    return target?.kind === "android" ? target : null;
  };
  const selectedSerial = () => selectedTarget()?.id ?? null;
  const pinnedMissing = () => Boolean(project?.flutterSdk?.pinned && !project.flutterSdk.installed);

  // ---- skeleton ----------------------------------------------------------------
  panel.setAttribute("aria-label", "Run a project");

  const icon = (name) => `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const barName = Object.assign(document.createElement("span"), { className: "proj" });
  const barType = Object.assign(document.createElement("span"), { className: "meta" });
  const barStatus = Object.assign(document.createElement("span"), { id: "runBarStatus" });
  barStatus.append(barName, barType);

  const phase = Object.assign(document.createElement("span"), { id: "runPhase", className: "phase", hidden: true });
  phase.append(Object.assign(document.createElement("span"), { className: "dot" }));
  const phaseValue = Object.assign(document.createElement("span"), { id: "runPhaseText" });
  phase.append(phaseValue);

  const device = Object.assign(document.createElement("span"), { className: "meta", hidden: true });
  const spacer = Object.assign(document.createElement("span"), { className: "spacer" });

  const runButton = Object.assign(document.createElement("button"), {
    id: "runRun", type: "button", className: "btn primary", title: "Build and run on this device", innerHTML: icon("play"),
  });
  const runLabel = Object.assign(document.createElement("span"), { className: "label", textContent: "Run" });
  runButton.append(runLabel);

  const barButton = (id, name, title, extra = {}) => {
    const button = Object.assign(document.createElement("button"), {
      id, type: "button", className: "btn icon", title, innerHTML: icon(name), ...extra,
    });
    button.setAttribute("aria-label", title);
    return button;
  };
  const stopButton = barButton("runStop", "stop", "Stop", { disabled: true });
  const reloadButton = barButton("runReload", "bolt", "Hot reload", { hidden: true });
  const restartButton = barButton("runRestart", "restart", "Hot restart", { hidden: true });
  const collapseButton = barButton("runCollapse", "down", "Collapse run panel");

  const bar = document.createElement("div");
  bar.id = "runBar";
  bar.append(barStatus, phase, device, spacer, runButton, stopButton, reloadButton, restartButton, collapseButton);

  const pathInput = document.createElement("input");
  pathInput.id = "runPath";
  pathInput.setAttribute("list", "runRecents");
  pathInput.placeholder = "Project folder, e.g. ~/code/my_app";
  pathInput.setAttribute("aria-label", "Project folder");
  pathInput.autocomplete = "off";
  pathInput.spellcheck = false;

  const datalist = document.createElement("datalist");
  datalist.id = "runRecents";

  const openButton = Object.assign(document.createElement("button"), { id: "runOpen", textContent: "Open", title: "Read this project's variants" });
  const refreshButton = Object.assign(document.createElement("button"), {
    id: "runRefresh", textContent: "↻", title: "Read the variants again", hidden: true, "aria-label": "Refresh variants",
  });
  const changeButton = Object.assign(document.createElement("button"), {
    id: "runChange", textContent: "Change", title: "Open a different project folder", hidden: true,
  });

  const projectLabel = Object.assign(document.createElement("span"), { id: "runProject", className: "meta", hidden: true });
  const projectInfo = document.createElement("span");
  projectInfo.className = "projectInfo";
  projectInfo.append(projectLabel, refreshButton, changeButton);

  const pathLabel = Object.assign(document.createElement("span"), { className: "lbl", textContent: "Project" });
  const pathRow = document.createElement("div");
  pathRow.className = "row";
  pathRow.append(pathLabel, pathInput, datalist, openButton, projectInfo);

  const note = Object.assign(document.createElement("p"), { id: "runNote", className: "meta", role: "status", hidden: true });
  const error = Object.assign(document.createElement("p"), { id: "runError", className: "error", role: "alert", hidden: true });

  const options = document.createElement("div");
  options.id = "runOptions";
  options.className = "row";
  const label = (value) => Object.assign(document.createElement("span"), { className: "lbl", textContent: value });

  const installNote = Object.assign(document.createElement("span"), { id: "runInstallNote", className: "meta" });
  const installButton = Object.assign(document.createElement("button"), { id: "runInstall" });
  const installRow = document.createElement("div");
  installRow.id = "runInstallRow";
  installRow.className = "row";
  installRow.hidden = true;
  installRow.append(installNote, installButton);

  const clearButton = Object.assign(document.createElement("button"), {
    id: "runClear", type: "button", className: "btn", textContent: "Clear", title: "Clear the log view (the server keeps it)",
  });

  const log = Object.assign(document.createElement("pre"), { id: "runLog" });
  log.setAttribute("aria-label", "Run output");
  log.setAttribute("tabindex", "0");

  const logWrap = document.createElement("div");
  logWrap.id = "runLogWrap";
  logWrap.append(log, clearButton);

  panel.replaceChildren(bar, pathRow, note, error, installRow, options, logWrap);

  // ---- helpers -----------------------------------------------------------------
  let noteText = "";
  function setNote(message) {
    noteText = message ?? "";
    note.textContent = noteText;
    note.hidden = !noteText;
  }
  function showError(message) {
    error.textContent = text(message);
    error.hidden = false;
  }
  function clearError() {
    error.textContent = "";
    error.hidden = true;
  }
  function setOpening(value) {
    opening = value;
    openButton.disabled = value;
    openButton.textContent = value ? "Reading…" : "Open";
    refreshButton.disabled = value;
    renderControls();
  }

  function renderRecents() {
    const items = [];
    const seen = new Set();
    if (suggestedPath && !recents.some((entry) => entry.path === suggestedPath)) {
      items.push(new Option(`${suggestedPath} (this workspace)`, suggestedPath));
      seen.add(suggestedPath);
    }
    for (const entry of recents) {
      if (seen.has(entry.path)) continue;
      seen.add(entry.path);
      const type = entry.type === "flutter" ? "Flutter" : entry.type === "gradle" ? "Android" : "";
      items.push(new Option(type ? `${entry.name} · ${type}` : entry.name, entry.path));
    }
    datalist.replaceChildren(...items);
  }

  async function loadRecents(candidatePath = contextPath) {
    try {
      const query = candidatePath ? `?path=${encodeURIComponent(candidatePath)}` : "";
      const data = await getJson(`/run/projects${query}`);
      recents = Array.isArray(data.recents) ? data.recents : [];
      suggestedPath = typeof data.suggested === "string" ? data.suggested : null;
      recentsLoaded = true;
      renderRecents();
      return data;
    } catch (cause) {
      if (!recentsLoaded && !panel.hidden) showError(errorText(cause));
      return null;
    }
  }

  function deviceLabel(serial) {
    const target = selectedTarget();
    if (target && (!serial || target.id === serial)) return target.label;
    return serial || "this device";
  }

  // ---- selection ---------------------------------------------------------------
  function recentLast() {
    const entry = recents.find((item) => item.path === project?.path);
    return entry?.last && typeof entry.last === "object" ? entry.last : null;
  }

  function gradleSelection() {
    const select = $("runVariant");
    return { installTask: select?.value ?? null };
  }

  function flutterSelection() {
    const flavor = $("runFlavor");
    const mode = $("runMode");
    const target = $("runTarget");
    const args = $("runArgs");
    return {
      flavor: variants?.flavors?.length ? (flavor?.value ?? null) : null,
      mode: mode?.value ?? "debug",
      target: target?.value || null,
      args: splitArgs(args?.value),
    };
  }

  function renderGradle(preferred) {
    const list = Array.isArray(variants?.variants) ? variants.variants : [];
    if (!list.length) {
      options.append(Object.assign(document.createElement("span"), { className: "meta", textContent: "No installable variants." }));
      return;
    }
    const modules = new Set(list.map((variant) => variant.module).filter(Boolean));
    const prefixModule = modules.size > 1;

    const select = Object.assign(document.createElement("select"), {
      id: "runVariant", "aria-label": "Variant", className: "grow",
    });
    for (const variant of list) {
      const module = prefixModule && variant.module ? `${variant.module.replace(/^:/, "")} · ` : "";
      select.append(new Option(`${module}${variant.name} · ${variant.applicationId}`, variant.installTask));
    }
    const last = recentLast();
    const wanted = preferred?.installTask ?? last?.installTask ?? null;
    select.value = list.some((variant) => variant.installTask === wanted) ? wanted : list[0].installTask;
    options.append(label("Variant"), select);
  }

  function renderFlutter(preferred) {
    const flavors = Array.isArray(variants?.flavors) ? variants.flavors : [];
    const modes = Array.isArray(variants?.modes) && variants.modes.length ? variants.modes : ["debug", "profile", "release"];
    const targets = Array.isArray(variants?.targets) ? variants.targets : [];
    const presets = Array.isArray(variants?.presets) ? variants.presets : [];
    const last = recentLast();
    const selected = preferred ?? (last && (last.mode !== undefined || last.flavor !== undefined) ? last : null);

    const presetSelect = Object.assign(document.createElement("select"), { id: "runPreset", "aria-label": "Preset" });
    presetSelect.append(new Option("Custom", ""));
    presets.forEach((preset, index) => presetSelect.append(new Option(preset.name, String(index))));

    const flavorSelect = Object.assign(document.createElement("select"), { id: "runFlavor", "aria-label": "Flavor" });
    for (const flavor of flavors) flavorSelect.append(new Option(flavor, flavor));
    flavorSelect.hidden = !flavors.length;

    const modeSelect = Object.assign(document.createElement("select"), { id: "runMode", "aria-label": "Mode" });
    for (const mode of modes) modeSelect.append(new Option(mode, mode));

    const targetSelect = Object.assign(document.createElement("select"), { id: "runTarget", "aria-label": "Entry point" });
    targetSelect.append(new Option("Default (lib/main.dart)", ""));
    for (const entry of targets) targetSelect.append(new Option(entry, entry));

    const argsInput = Object.assign(document.createElement("input"), {
      id: "runArgs", placeholder: "--dart-define=KEY=value", "aria-label": "Extra Flutter arguments", spellcheck: false,
    });

    const fill = (selection) => {
      if (flavors.length) {
        const flavor = flavors.includes(selection?.flavor) ? selection.flavor : flavors[0];
        flavorSelect.value = flavor;
      }
      modeSelect.value = modes.includes(selection?.mode) ? selection.mode : (modes.includes("debug") ? "debug" : modes[0]);
      targetSelect.value = targets.includes(selection?.target) ? selection.target : "";
      argsInput.value = joinArgs(selection?.args);
    };

    if (selected) {
      fill(selected);
      // A remembered selection that is exactly a preset shows as that preset, not "Custom".
      const match = presets.findIndex((preset) =>
        (preset.flavor ?? null) === (flavorSelect.value || null) &&
        preset.mode === modeSelect.value &&
        (preset.target ?? null) === (targetSelect.value || null) &&
        JSON.stringify(preset.args ?? []) === JSON.stringify(splitArgs(argsInput.value)));
      if (match >= 0) presetSelect.value = String(match);
    } else if (presets.length) {
      presetSelect.value = "0";
      fill(presets[0]);
    } else {
      fill({ flavor: flavors[0] ?? null, mode: "debug", target: null, args: [] });
    }

    // A preset fills the other fields; touching any field turns the preset back into "Custom".
    presetSelect.addEventListener("change", () => {
      const preset = presets[Number(presetSelect.value)];
      if (!preset) return;
      fill(preset);
    });
    for (const field of [flavorSelect, modeSelect, targetSelect, argsInput]) {
      field.addEventListener("change", () => {
        presetSelect.value = "";
      });
      field.addEventListener("input", () => {
        presetSelect.value = "";
      });
    }

    const order = [
      [label("Preset"), presetSelect],
      [label("Flavor"), flavorSelect],
      [label("Mode"), modeSelect],
      [label("Entry"), targetSelect],
      [null, argsInput],
    ];
    for (const [lab, field] of order) {
      if (field.hidden) continue;
      if (lab) options.append(lab);
      options.append(field);
    }
  }

  function renderOptions(preferred = null) {
    options.replaceChildren();
    if (!project || !variants) return;
    if (project.type === "gradle") renderGradle(preferred?.gradle);
    else renderFlutter(preferred?.flutter);
  }

  function renderProject() {
    const showInput = !project || editingPath;
    pathInput.hidden = !showInput;
    openButton.hidden = !showInput;
    projectInfo.hidden = !project;
    projectLabel.hidden = !project;
    refreshButton.hidden = !project;
    changeButton.hidden = !project;
    changeButton.textContent = editingPath ? "Cancel" : "Change";
    changeButton.title = editingPath ? "Keep the current project" : "Open a different project folder";
    projectLabel.textContent = project?.path ?? "";
    projectLabel.title = project?.path ?? "";
    renderControls();
  }

  // ---- run controls ------------------------------------------------------------
  // A flex drawer with only max-height stays content-sized; give the log real room once there is
  // output (or a job starting up), and keep the empty picker compact.
  function syncHeight() {
    panel.classList.toggle("tall", !collapsed && (isActive(job) || log.childElementCount > 0));
  }

  function setCollapsed(value, { persist = true } = {}) {
    collapsed = Boolean(value);
    panel.classList.toggle("collapsed", collapsed);
    collapseButton.setAttribute("aria-expanded", String(!collapsed));
    collapseButton.setAttribute("aria-label", collapsed ? "Expand run panel" : "Collapse run panel");
    collapseButton.title = collapsed ? "Expand run panel" : "Collapse run panel (keeps running)";
    collapseButton.innerHTML = icon(collapsed ? "up" : "down");
    if (persist) {
      try { localStorage.setItem("mobile-pane.runCollapsed", collapsed ? "1" : "0"); } catch {}
    }
    syncHeight();
    if (!collapsed && log.childElementCount > 0) log.scrollTop = log.scrollHeight;
  }

  function renderControls() {
    syncHeight();
    const target = selectedTarget();
    const android = target?.kind === "android";
    const missing = pinnedMissing();

    let title = "";
    if (!project) title = "Open a project folder first";
    else if (!android) title = "Run works on Android phones and emulators";
    else if (missing) title = `Flutter ${project.flutterSdk.pinned} is not installed`;
    else if (opening) title = "Reading variants…";
    runButton.disabled = Boolean(title);
    runButton.title = title || "Build and run on this device";
    const selectedJob = job?.serial === target?.id ? job : null;
    const runText = isActive(selectedJob) && selectedJob.kind !== "install" ? "Run again" : "Run";
    runLabel.textContent = runText;
    runButton.setAttribute("aria-label", runText);

    stopButton.disabled = !isActive(selectedJob);

    const flutter = project?.type === "flutter" || selectedJob?.kind === "flutter";
    reloadButton.hidden = !flutter;
    restartButton.hidden = !flutter;
    reloadButton.disabled = !selectedJob?.canReload;
    restartButton.disabled = !selectedJob?.canReload;

    installRow.hidden = !missing;
    if (missing) {
      installNote.textContent = `Flutter ${project.flutterSdk.pinned} is not installed.`;
      installButton.textContent = `Install Flutter ${project.flutterSdk.pinned}`;
      installButton.disabled = isActive(job);
    }

    const type = project ? (project.type === "flutter" ? `Flutter${project.flutterSdk?.pinned ? ` ${project.flutterSdk.pinned}` : ""}` : "Android (Gradle)") : "";
    barName.textContent = project?.name ?? "Run";
    barType.textContent = type ? ` · ${type}` : "";

    const phaseLabel = selectedJob ? (selectedJob.error ? `${selectedJob.phase} · ${selectedJob.error}` : selectedJob.phase) : project ? "Ready" : "";
    phase.hidden = !phaseLabel;
    phase.classList.toggle("bad", Boolean(selectedJob?.error) || selectedJob?.phase === "failed");
    // Green only while something runs; Ready and Stopped are grey.
    phase.classList.toggle("idle", !isActive(selectedJob) && !phase.classList.contains("bad"));
    phaseValue.textContent = phaseLabel;

    const showDevice = Boolean(selectedJob && selectedJob.kind !== "install" && selectedJob.serial && selectedJob.serial !== target?.id);
    device.hidden = !showDevice;
    device.textContent = showDevice ? `on ${deviceLabel(selectedJob.serial)}` : "";
  }

  // ---- log ---------------------------------------------------------------------
  function clearLogView() {
    log.replaceChildren();
    syncHeight();
  }

  function appendLines(lines) {
    if (!Array.isArray(lines) || !lines.length) return;
    const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 4;
    for (const line of lines) {
      const row = document.createElement("span");
      if (line.stream === "err") row.className = "err";
      else if (line.stream === "info") row.className = "info";
      row.textContent = `${text(line.text)}\n`;
      log.append(row);
    }
    while (log.childElementCount > 5000) log.firstElementChild.remove();
    syncHeight();
    if (atBottom) log.scrollTop = log.scrollHeight;
  }

  // ---- polling -----------------------------------------------------------------
  function wantsPoll() {
    return !panel.hidden || isActive(job);
  }

  function startPolling() {
    if (pollTimer || pollInFlight) return;
    pollTimer = setTimeout(tick, 0);
  }

  function stopPolling() {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
  }

  async function tick() {
    pollTimer = null;
    try {
      await poll();
    } catch (cause) {
      if (!panel.hidden) showError(errorText(cause));
    }
    if (wantsPoll()) pollTimer = setTimeout(tick, 500);
  }

  async function poll() {
    if (pollInFlight) return;
    const serial = selectedSerial();
    if (serial !== viewSerial) {
      viewSerial = serial;
      since = 0;
      lastJobId = null;
      job = null;
      clearLogView();
      renderControls();
    }
    pollInFlight = true;
    try {
      const statePath = (after) => {
        const params = new URLSearchParams({ since: String(after) });
        if (project?.path) params.set("path", project.path);
        if (serial) params.set("serial", serial);
        return `/run/state?${params}`;
      };
      let state = await getJson(statePath(since));
      if (selectedSerial() !== serial) return;
      // Without a device the only job worth showing is a Flutter install, which has no serial.
      if (!serial && state.job?.kind !== "install") {
        if (job) {
          job = null;
          renderControls();
        }
        return;
      }
      const id = state.job?.id ?? null;
      if (id !== lastJobId) {
        lastJobId = id;
        if (id !== null) {
          // A new job: show its log from the start, not just what arrived after this poll.
          clearLogView();
          since = 0;
          state = await getJson(statePath(0));
          if (selectedSerial() !== serial) return;
        }
      }
      appendLines(state.lines);
      // `since` is the last sequence number shown. Advancing by what was actually received is safe
      // whether the server's `next` is the last seq or the next one to assign.
      const received = Array.isArray(state.lines) ? state.lines : [];
      if (received.length) since = Math.max(since, ...received.map((line) => Number(line.seq) || 0));
      applyJob(state.job ?? null);
    } finally {
      pollInFlight = false;
    }
  }

  function applyJob(next) {
    job = next;
    if (next?.kind === "install" && END_PHASES.has(next.phase) && !refreshedInstallJobs.has(next.id)) {
      refreshedInstallJobs.add(next.id);
      refreshProject();
    }
    renderControls();
  }

  // ---- project open / refresh --------------------------------------------------
  async function openProject(value, { refresh = false, silent = false, preferred = null, byHand = false } = {}) {
    const path = text(value).trim();
    if (!path) return showError("Type a project folder first.");
    const token = ++openToken;
    clearError();
    if (!silent) {
      setNote(refresh && project?.type === "flutter"
        ? "Refreshing variants…"
        : "Reading variants with Gradle… the first time can take a minute");
      setOpening(true);
    }
    try {
      const data = await postJson("/run/variants", refresh ? { path, refresh: true } : { path });
      if (token !== openToken) return;
      const previousPath = project?.path ?? null;
      project = data.project ?? null;
      variants = data.variants ?? null;
      if (byHand && project?.path) {
        pickedByHand = true;
        try { sessionStorage.setItem("mobile-pane.customProject", project.path); } catch {}
      }
      editingPath = false;
      // Another project's build output would be misleading under this one; keep the server buffer.
      if (previousPath && project?.path !== previousPath) clearLogView();
      renderProject();
      renderOptions(preferred);
      if (!silent) loadRecents(contextPath);
    } catch (cause) {
      if (token !== openToken) return;
      showError(errorText(cause)); // keep a project and a running job already on screen
    } finally {
      if (token === openToken) {
        setOpening(false);
        setNote("");
      }
    }
  }

  async function autoOpenForPath(candidatePath) {
    const data = await loadRecents(candidatePath);
    if (!data || pickedByHand || opening) return;
    if (!project) {
      if (data.suggested) await openProject(data.suggested);
      else if (data.current) setNote("Current project is not a Flutter or Android project.");
    } else if (!isActive(job) && data.suggested && data.suggested !== project.path) {
      await openProject(data.suggested);
    }
  }

  async function autoOpenCurrent() {
    if (autoOpening) return;
    autoOpening = true;
    try {
      if (!bridgePromise) bridgePromise = waitForBridge();
      const bridge = await bridgePromise;
      if (bridge && !bridgeSubscribed) {
        bridgeSubscribed = true;
        bridge.onContextChange?.((ctx) => {
          const nextPath = readContextPath(ctx);
          contextPath = nextPath;
          if (pickedByHand || isActive(job)) return;
          if (nextPath && nextPath === project?.path) return;
          if (panel.hidden) {
            project = null;
            variants = null;
            renderProject();
            renderOptions();
            return;
          }
          autoOpenForPath(nextPath);
        });
      }
      if (bridge?.context) {
        contextPath = readContextPath(await bridge.context().catch(() => null));
      }
      await autoOpenForPath(contextPath);
    } finally {
      autoOpening = false;
    }
  }

  async function refreshProject() {
    if (!project) return;
    const preferred = project.type === "gradle"
      ? { gradle: gradleSelection() }
      : { flutter: flutterSelection() };
    await openProject(project.path, { silent: true, preferred });
  }

  // ---- actions -----------------------------------------------------------------
  async function startRun() {
    const target = androidTarget();
    if (!project) return showError("Open a project folder first.");
    if (!target) return showError("Run works on Android phones and emulators.");
    if (pinnedMissing()) return showError(`Flutter ${project.flutterSdk.pinned} is not installed.`);
    clearError();
    runButton.disabled = true;
    try {
      const panePath = getPanePath?.() ?? contextPath;
      const body = {
        path: project.path,
        serial: target.id,
        ...(panePath ? { panePath } : {}),
        ...(project.type === "gradle" ? { gradle: gradleSelection() } : { flutter: flutterSelection() }),
      };
      const data = await postJson("/run/start", body);
      if (data?.job) {
        job = data.job;
        lastJobId = data.job.id;
        since = 0;
        clearLogView();
      }
      renderControls();
      startPolling();
    } catch (cause) {
      showError(errorText(cause));
    } finally {
      renderControls();
    }
  }

  async function stopRun() {
    const serial = selectedSerial();
    if (!serial) return;
    clearError();
    stopButton.disabled = true;
    try {
      await postJson("/run/stop", { path: job?.path ?? project?.path, serial });
      startPolling();
    } catch (cause) {
      showError(errorText(cause));
    } finally {
      renderControls();
    }
  }

  async function reloadRun(full) {
    const serial = selectedSerial();
    if (!serial) return;
    clearError();
    try {
      await postJson("/run/reload", { path: job?.path ?? project?.path, serial, full });
      startPolling();
    } catch (cause) {
      showError(errorText(cause));
    }
    renderControls();
  }

  async function installFlutter() {
    const version = project?.flutterSdk?.pinned;
    if (!version) return;
    clearError();
    installButton.disabled = true;
    try {
      await postJson("/run/install-flutter", { version, path: project.path });
      startPolling();
    } catch (cause) {
      showError(errorText(cause));
    }
    renderControls();
  }

  // ---- toggle & wiring ---------------------------------------------------------
  function setOpen(value, { persist = true } = {}) {
    panel.hidden = !value;
    toggle.setAttribute("aria-expanded", String(value));
    toggle.setAttribute("aria-pressed", String(value));
    if (persist) {
      try { localStorage.setItem("mobile-pane.run", value ? "open" : "closed"); } catch {}
    }
    if (value) {
      renderControls();
      startPolling();
      if (!project && !opening) {
        if (rememberedPath) {
          const path = rememberedPath;
          rememberedPath = null;
          openProject(path, { byHand: true });
        } else if (!pickedByHand) {
          autoOpenCurrent();
        } else if (!recentsLoaded) {
          loadRecents(contextPath);
        }
      } else if (!recentsLoaded) {
        loadRecents(contextPath);
      }
    } else if (!isActive(job)) {
      stopPolling();
    }
  }

  let open = false;
  try { open = localStorage.getItem("mobile-pane.run") === "open"; } catch {}

  toggle.addEventListener("click", () => setOpen(panel.hidden));
  collapseButton.addEventListener("click", () => setCollapsed(!collapsed));
  openButton.addEventListener("click", () => openProject(pathInput.value, { byHand: true }));
  refreshButton.addEventListener("click", () => openProject(project?.path ?? pathInput.value, { refresh: true }));
  changeButton.addEventListener("click", () => {
    editingPath = !editingPath;
    if (!editingPath) clearError();
    renderProject();
    if (editingPath) {
      pathInput.value = project?.path ?? "";
      pathInput.focus();
      pathInput.select();
    }
  });
  pathInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      openProject(pathInput.value, { byHand: true });
    }
  });
  runButton.addEventListener("click", startRun);
  stopButton.addEventListener("click", stopRun);
  reloadButton.addEventListener("click", () => reloadRun(false));
  restartButton.addEventListener("click", () => reloadRun(true));
  installButton.addEventListener("click", installFlutter);
  clearButton.addEventListener("click", clearLogView);
  window.addEventListener("mobile-pane-target-change", ({ detail }) => {
    activeTargetKey = detail?.key ?? null;
    renderControls();
    startPolling();
  });

  // A project typed into the field (or picked from the datalist) still needs Open.
  setCollapsed(collapsed, { persist: false });
  setOpen(open, { persist: false });
  renderProject();
  renderControls();
  startPolling(); // read the current job once, even while the drawer is closed
}
