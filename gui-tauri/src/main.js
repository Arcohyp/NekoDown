const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const { open } = window.__TAURI__.dialog || {};
const { readText } = (window.__TAURI__.clipboardManager || {});
const { sendNotification } = (window.__TAURI__.notification || {});

// ---------------------------------------------------------------------------
// Theme resolution.
//
// Themes are plain "light" / "dark", matching how the official site (and every
// other app) names them. The old names "sakura" / "neko" are migrated on read,
// so an existing install keeps its choice instead of silently resetting.
//
// This runs at module scope on purpose. CSP is `script-src 'self'`, so the
// usual inline <head> bootstrap script is blocked outright; a deferred module
// is evaluated before first paint, which achieves the same thing -- no flash of
// the wrong theme on launch.
// ---------------------------------------------------------------------------
const THEME_KEY = "nekodown.theme";
const THEME_LIGHT = "light";
const THEME_DARK = "dark";
// The site's own default is light, so that is the fallback when the OS gives no
// signal at all (matchMedia unavailable).
const LEGACY_THEME_MAP = { neko: THEME_DARK, sakura: THEME_LIGHT };

const darkQuery = window.matchMedia?.("(prefers-color-scheme: dark)");

function resolveInitialTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved) {
    if (saved === THEME_LIGHT || saved === THEME_DARK) return saved;
    const migrated = LEGACY_THEME_MAP[saved];
    if (migrated) {
      localStorage.setItem(THEME_KEY, migrated);
      return migrated;
    }
  }
  // First run: follow the OS, like the site does.
  return darkQuery?.matches ? THEME_DARK : THEME_LIGHT;
}

let activeTheme = resolveInitialTheme();
document.body.dataset.theme = activeTheme;

// Keep following the OS only while the user has not made an explicit choice, so
// a system light/dark switch is honoured without overriding a deliberate pick.
darkQuery?.addEventListener?.("change", (e) => {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === THEME_LIGHT || saved === THEME_DARK) return;
  activeTheme = e.matches ? THEME_DARK : THEME_LIGHT;
  document.body.dataset.theme = activeTheme;
});

// Each download = 1 powershell.exe + 1 aria2c.exe. Keep the in-flight count low
// enough to avoid process/memory storms but high enough to saturate the link.
const DEFAULT_MAX_PARALLEL = 3;

/**
 * Run `worker` over every item with at most `limit` in flight.
 * Mirrors Promise.allSettled semantics: never rejects, results keep input order.
 */
async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function lane() {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { status: "fulfilled", value: await worker(items[i], i) };
      } catch (reason) {
        results[i] = { status: "rejected", reason };
      }
    }
  }
  // Clamp here too: with limit<=0 no lane would ever spawn and every result
  // slot would stay a hole, which reads as "fulfilled with undefined".
  const lanes = Math.max(1, Math.min(Math.floor(limit) || 1, items.length));
  const runners = [];
  for (let n = 0; n < lanes; n++) runners.push(lane());
  await Promise.all(runners);
  return results;
}

const state = {
  domain: "",
  shareId: "",
  files: [],
  outputDir: "",
  defaultConnections: 16,
  maxParallelDownloads: DEFAULT_MAX_PARALLEL,
  progressByPath: new Map(),
  sparkData: new Map(),
  downloading: false,
  activeDownloads: new Map(), // downloadId -> { file, li }
  cancelled: false,
  cancelling: new Set(), // file paths pending cancellation
  lastProgressTime: new Map(), // filePath -> timestamp
  fileProgress: new Map(), // filePath -> { cur, total, speed } (latest progress event)
  bridgeErrors: new Map(), // filePath -> structured error from the PS bridge
  stalledCheckInterval: null,
};

let i18nStrings = null; // null = not loaded yet
let i18nLang = "zh-CN";

function t(key, ...args) {
  // If i18n hasn't loaded, return the key so callers can still show something
  const s = i18nStrings?.[key] ?? key;
  if (!args.length) return s;
  return args.reduce((acc, a, i) => acc.replaceAll(`{${i}}`, a), s);
}

function fmtSize(n) {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0; let v = Number(n);
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2) + " " + u[i];
}
function fmtSpeed(bps) { return fmtSize(bps) + "/s"; }
// mm:ss, or h:mm:ss once the wait crosses an hour (multi-GB shares do).
function fmtDuration(sec) {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const p = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

function $(id) { return document.getElementById(id); }

function setStatus(key, kind, ...args) {
  const el = $("status");
  el.textContent = t(key, ...args);
  el.className = "status" + (kind ? " " + kind : "");
  el.dataset.statusKey = key;
  if (args.length) el.dataset.statusArgs = JSON.stringify(args);
  else delete el.dataset.statusArgs;
}

function setStatusRaw(text, kind) {
  const el = $("status");
  el.textContent = text;
  el.className = "status" + (kind ? " " + kind : "");
  delete el.dataset.statusKey;
  delete el.dataset.statusArgs;
}

/* ===== Sound Effects ===== */
let soundEnabled = true;
const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
function playTone(freq, duration, type = "sine", volume = 0.15) {
  if (!soundEnabled || !audioCtx) return;
  try {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    gain.gain.setValueAtTime(volume, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
  } catch (e) { console.error("Audio error:", e); }
}
function playSuccessSound() {
  if (!soundEnabled) return;
  playTone(523, 0.15, "sine", 0.12);      // C5
  setTimeout(() => playTone(784, 0.25, "sine", 0.15), 100); // G5
  setTimeout(() => playTone(1047, 0.35, "sine", 0.12), 200); // C6
}
function playFailSound() {
  if (!soundEnabled) return;
  playTone(200, 0.3, "triangle", 0.15);   // low A3
  setTimeout(() => playTone(150, 0.4, "triangle", 0.12), 150); // lower E3
}

/* ===== Confetti Celebration ===== */
function fireConfetti(x, y) {
  const canvas = document.createElement("canvas");
  canvas.style.position = "fixed";
  canvas.style.top = "0";
  canvas.style.left = "0";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.pointerEvents = "none";
  canvas.style.zIndex = "9999";
  document.body.appendChild(canvas);
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.scale(dpr, dpr);

  // Pull the palette from the live theme so confetti matches whatever accent
  // is active, instead of a hardcoded list that ignored the theme entirely.
  // Read from <body>, not <html>: the theme attribute lives on body[data-theme],
  // and :root only ever resolves to the light token set.
  const cs = getComputedStyle(document.body);
  const pick = (v, fb) => (cs.getPropertyValue(v).trim() || fb);
  const colors = [
    pick("--accent", "#ad4b6c"),
    pick("--cat", "#c93b76"),
    pick("--accent-text", "#e4b7c6"),
    pick("--success", "#059669"),
    pick("--warn", "#d97706"),
    "#f4c0d1",
  ];
  const particles = [];
  const originX = x ?? w / 2;
  const originY = y ?? h / 2;
  for (let i = 0; i < 60; i++) {
    const angle = Math.random() * Math.PI * 2;
    const speed = Math.random() * 6 + 2;
    particles.push({
      x: originX,
      y: originY,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 4,
      size: Math.random() * 4 + 2,
      color: colors[Math.floor(Math.random() * colors.length)],
      rotation: Math.random() * Math.PI,
      rotSpeed: (Math.random() - 0.5) * 0.2,
      life: 1.0,
      decay: Math.random() * 0.02 + 0.015,
    });
  }

  let startTime = null;
  function animate(ts) {
    if (!startTime) startTime = ts;
    ctx.clearRect(0, 0, w, h);
    let alive = false;
    for (const p of particles) {
      if (p.life <= 0) continue;
      alive = true;
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.15; // gravity
      p.rotation += p.rotSpeed;
      p.life -= p.decay;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rotation);
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size);
      ctx.restore();
    }
    if (alive) {
      requestAnimationFrame(animate);
    } else {
      canvas.remove();
    }
  }
  requestAnimationFrame(animate);
}

async function loadI18n() {
  try {
    let cfg = await invoke("get_config");
    let lang = cfg?.language;
    if (!lang || lang === "auto") {
      const detected = await invoke("get_lang_strings", { lang: "auto" });
      lang = detected.lang;
      const toSave = Object.assign({}, cfg, { language: lang });
      if (toSave.logEnabled === undefined) toSave.logEnabled = true;
      await invoke("save_config", { cfg: toSave });
    }
    const result = await invoke("get_lang_strings", { lang });
    i18nLang = result.lang;
    i18nStrings = result.strings || {};
    return true;
  } catch (e) {
    console.error("i18n load failed", e);
    return false;
  }
}

function updateLangBtn() {
  const btn = $("lang-btn");
  if (btn) btn.textContent = i18nLang === "zh-CN" ? "中" : "EN";
}

async function switchLanguage(targetLang) {
  try {
    console.log("[switchLanguage] fetching strings for", targetLang);
    const result = await invoke("get_lang_strings", { lang: targetLang });
    console.log("[switchLanguage] got strings, lang=", result.lang);
    i18nLang = result.lang;
    i18nStrings = result.strings || {};
    applyI18n();
    updateLangBtn();
    console.log("[switchLanguage] fetching config...");
    const cfg = await invoke("get_config");
    console.log("[switchLanguage] got config", cfg);
    const toSave = Object.assign({}, cfg, { language: targetLang });
    if (toSave.logEnabled === undefined) toSave.logEnabled = true;
    console.log("[switchLanguage] saving config...");
    await invoke("save_config", { cfg: toSave });
    console.log("[switchLanguage] done");
    return true;
  } catch (e) {
    console.error("[switchLanguage] FAILED", e);
    const msg = typeof e === "string" ? e : (e?.message || String(e));
    setStatusRaw("Lang error: " + msg, "error");
    return false;
  }
}

function cycleLang() {
  const next = i18nLang === "zh-CN" ? "en-US" : "zh-CN";
  switchLanguage(next);
}

function applyI18n() {
  document.querySelectorAll("[data-i18n]").forEach(el => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach(el => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
  document.querySelectorAll("[data-i18n-title]").forEach(el => {
    el.title = t(el.dataset.i18nTitle);
  });
  // Refresh status bar if it holds a translatable key.
  const statusEl = $("status");
  const statusKey = statusEl?.dataset.statusKey;
  if (statusKey && i18nStrings) {
    const args = statusEl.dataset.statusArgs ? JSON.parse(statusEl.dataset.statusArgs) : [];
    if (statusKey === "theme_changed") {
      const themeKey = args[0];
      const label = t(`theme_${themeKey}`) || themeKey;
      statusEl.textContent = t(statusKey, label);
    } else {
      statusEl.textContent = t(statusKey, ...args);
    }
  }
}

async function init() {
  // NOTE: the theme is already resolved at module scope (see resolveInitialTheme
  // above), which is what makes it apply before first paint. Re-reading
  // localStorage here would bypass the legacy neko/sakura migration and could
  // write an unrecognised value straight back onto <body>, so do not restore it
  // a second time.

  const i18nOk = await loadI18n();
  if (i18nOk) applyI18n();
  updateLangBtn();

  try {
    // Restore last-used output dir: localStorage > config.json > hardcoded default
    const cfg = await invoke("get_config");
    soundEnabled = cfg.soundEnabled ?? true;
    if (cfg.defaultConnections) state.defaultConnections = cfg.defaultConnections;
    if (cfg.maxParallelDownloads) state.maxParallelDownloads = cfg.maxParallelDownloads;
    const savedDir = localStorage.getItem("nekodown.outputDir");
    if (savedDir) {
      state.outputDir = savedDir;
    } else {
      state.outputDir = cfg.defaultOutputDir || await invoke("get_default_output_dir");
    }
    $("output-dir").textContent = state.outputDir;
  } catch (e) {
    console.error("get_default_output_dir failed", e);
    $("output-dir").textContent = t("not_configured");
  }

  try {
    const ver = await invoke("get_version");
    const tag = $("brand-version");
    if (tag) tag.textContent = "v" + ver;
  } catch (e) {
    console.error("get_version failed", e);
  }

  $("parse-btn").addEventListener("click", onParse);
  $("clear-link-btn").addEventListener("click", () => {
    $("link-input").value = "";
    $("link-input").focus();
  });
  $("link-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") onParse();
  });

  $("select-all-btn").addEventListener("click", () => setAllChecked(true));
  $("deselect-btn").addEventListener("click", () => setAllChecked(false));
  $("clear-files-btn").addEventListener("click", () => {
    state.files = [];
    renderFiles();
    $("download-btn").disabled = true;
    $("info-name").textContent = "—";
    $("info-owner").textContent = "—";
    $("info-views").textContent = "—";
    $("info-downloads").textContent = "—";
    setStatus("ready");
  });
  $("download-btn").addEventListener("click", onDownload);
  $("cancel-btn").addEventListener("click", onCancel);
  $("open-folder-btn").addEventListener("click", () => {
    if (state.outputDir) invoke("open_folder", { path: state.outputDir });
  });
  $("clear-progress-btn").addEventListener("click", clearCompletedProgress);
  $("choose-dir-btn").addEventListener("click", chooseDir);
  $("theme-btn").addEventListener("click", cycleTheme);

  $("settings-btn").addEventListener("click", openSettings);
  $("settings-close").addEventListener("click", closeSettings);
  $("settings-overlay").addEventListener("click", (e) => {
    if (e.target.id === "settings-overlay") closeSettings();
  });
  $("settings-save").addEventListener("click", applySettings);
  $("lang-btn").addEventListener("click", cycleLang);

  await listen("download-event", (e) => onDownloadEvent(e.payload));
  await listen("download-log", (e) => console.log("[ps]", e.payload?.line));

  // Single global listener: resolves the promise of any finished download,
  // including retries started after a batch has ended.
  await listen("download-finished", (e) => {
    const p = e.payload;
    if (p && p.downloadId) {
      const entry = state.activeDownloads.get(p.downloadId);
      if (entry && entry._resolve) entry._resolve(p);
    }
  });

  // Esc closes any open modal.
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if ($("settings-overlay").classList.contains("active")) closeSettings();
    else if ($("exit-confirm-overlay").classList.contains("active")) hideExitConfirm();
  });

  /* ===== Title Bar Buttons ===== */
  $("tb-min").addEventListener("click", () => invoke("minimize_window"));
  $("tb-max").addEventListener("click", () => invoke("maximize_window"));
  $("tb-tray").addEventListener("click", () => invoke("hide_window"));
  $("tb-close").addEventListener("click", async () => {
    const cfg = await invoke("get_config");
    // closeAction alone is authoritative: anything other than "ask" acts
    // immediately, whether set in Settings or via the exit dialog's checkbox.
    if (cfg.closeAction && cfg.closeAction !== "ask") {
      if (cfg.closeAction === "exit") {
        invoke("exit_app");
      } else {
        invoke("hide_window");
      }
      return;
    }
    showExitConfirm();
  });

  /* ===== Exit Confirm Dialog ===== */
  $("exit-action-tray").addEventListener("click", async () => {
    const remember = $("remember-exit-choice").checked;
    if (remember) {
      try {
        const cfg = await invoke("get_config");
        cfg.closeAction = "tray";
        cfg.rememberCloseAction = true;
        await invoke("save_config", { cfg });
      } catch (e) {
        console.error("save close action failed", e);
      }
    }
    hideExitConfirm();
    invoke("hide_window");
  });
  $("exit-action-exit").addEventListener("click", async () => {
    const remember = $("remember-exit-choice").checked;
    if (remember) {
      try {
        const cfg = await invoke("get_config");
        cfg.closeAction = "exit";
        cfg.rememberCloseAction = true;
        await invoke("save_config", { cfg });
      } catch (e) {
        console.error("save close action failed", e);
      }
    }
    hideExitConfirm();
    invoke("exit_app");
  });
  $("exit-confirm-overlay").addEventListener("click", (e) => {
    if (e.target.id === "exit-confirm-overlay") hideExitConfirm();
  });

  // Listen for Alt+F4 / system close
  await listen("show-exit-confirm", () => showExitConfirm());

  window.addEventListener("focus", tryAutoPaste);
  await tryAutoPaste();

  // Delayed update check (don't block init, don't nag immediately).
  setTimeout(() => checkForUpdate(), 8000);

  setStatus("ready");
}

function showExitConfirm() {
  const hint = $("exit-hint");
  if (hint) {
    if (state.downloading && state.activeDownloads.size > 0) {
      hint.classList.remove("hidden");
      // "exit_will_cancel_downloads" never existed in lang.json, so t() fell
      // through to returning the raw key name as visible text.
      hint.textContent = t("exit_confirm_hint");
    } else {
      hint.classList.add("hidden");
    }
  }
  $("exit-confirm-overlay").classList.add("active");
  // Focus the SAFE action by default — Enter should minimize to tray, not kill
  // running downloads.
  enterModal($("exit-confirm-overlay"), "exit-action-tray");
}
function hideExitConfirm() {
  $("exit-confirm-overlay").classList.remove("active");
  exitModal();
}

/* ===== Modal focus management =====
   Before: opening a dialog left focus on <body> and all ~29 background
   controls stayed reachable via Tab (measured in the UX walk). Now: the
   background goes inert, Tab cycles inside the dialog only, a sensible
   control receives focus on open, and focus returns to the opener on close. */
const MODAL_FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const modalState = { lastFocused: null, overlay: null };

function modalTrapKeydown(e) {
  if (e.key !== "Tab") return;
  const overlay = modalState.overlay;
  if (!overlay) return;
  const items = [...overlay.querySelectorAll(MODAL_FOCUSABLE)]
    .filter((el) => el.getClientRects().length > 0);
  if (items.length === 0) return;
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && (active === first || !overlay.contains(active))) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (active === last || !overlay.contains(active))) {
    e.preventDefault();
    first.focus();
  }
}

function enterModal(overlay, firstFocusId) {
  // Only one modal is ever open at a time in this app; ignore re-entry.
  if (modalState.overlay) return;
  modalState.lastFocused = document.activeElement;
  modalState.overlay = overlay;
  document.addEventListener("keydown", modalTrapKeydown);
  for (const bg of document.querySelectorAll(".titlebar, .app")) {
    if ("inert" in bg) bg.inert = true;
  }
  const target = (firstFocusId && document.getElementById(firstFocusId)) ||
    overlay.querySelector(MODAL_FOCUSABLE);
  if (target) target.focus();
}

function exitModal() {
  if (!modalState.overlay) return;
  document.removeEventListener("keydown", modalTrapKeydown);
  for (const bg of document.querySelectorAll(".titlebar, .app")) {
    if ("inert" in bg) bg.inert = false;
  }
  const back = modalState.lastFocused;
  modalState.overlay = null;
  modalState.lastFocused = null;
  if (back && back.isConnected && typeof back.focus === "function") back.focus();
}

/* ===== Update Notifier ===== */

// Release page used as the manual-download fallback whenever the in-app
// updater fails (see docs/UPDATE_STRATEGY.md section 5: the fallback must be
// unconditional, otherwise a blocked CDN turns "update" into "nothing").
const UPDATE_RELEASE_URL = "https://github.com/Arcohyp/NekoDown/releases/latest";

function openUpdatePage() {
  const opener = window.__TAURI__?.opener;
  if (opener?.openUrl) opener.openUrl(UPDATE_RELEASE_URL);
  else window.open(UPDATE_RELEASE_URL, "_blank");
}

// Drives the banner progress bar from `update-progress` events emitted by the
// Rust install_update command ({phase, received, total}, ~10/s).
let updateProgressUnlisten = null;

function setUpdateStatus(text) {
  $("update-status-text").textContent = text;
}

function applyUpdateProgress(p) {
  const fill = $("update-progress-fill");
  const prog = $("update-progress");
  if (p.phase === "downloading") {
    if (p.total > 0) {
      const pct = Math.min(100, Math.round((p.received / p.total) * 100));
      fill.style.width = pct + "%";
      prog.classList.remove("indeterminate");
      prog.setAttribute("aria-valuenow", String(pct));
      setUpdateStatus(t("update_downloading_pct", fmtSize(p.received), fmtSize(p.total)));
    } else {
      // No Content-Length (some CDNs strip it): sweep animation instead.
      prog.classList.add("indeterminate");
      setUpdateStatus(t("update_downloading"));
    }
  } else if (p.phase === "verifying") {
    fill.style.width = "100%";
    prog.classList.remove("indeterminate");
    prog.setAttribute("aria-valuenow", "100");
    setUpdateStatus(t("update_verifying"));
  } else if (p.phase === "installing") {
    setUpdateStatus(t("update_installing"));
  }
}

function resetUpdateBanner() {
  const prog = $("update-progress");
  prog.classList.add("hidden");
  prog.classList.remove("indeterminate");
  $("update-progress-fill").style.width = "0";
  $("update-actions").classList.remove("hidden");
  $("update-now-btn").disabled = false;
  $("update-later-btn").disabled = false;
}

async function startUpdateInstall() {
  const nowBtn = $("update-now-btn");
  if (nowBtn.disabled) return; // guard against double-click / re-entry

  $("update-actions").classList.add("hidden");
  const prog = $("update-progress");
  prog.classList.remove("hidden");
  $("update-progress-fill").style.width = "0";
  prog.classList.remove("indeterminate");
  setUpdateStatus(t("update_checking"));
  nowBtn.disabled = true;
  $("update-later-btn").disabled = true;

  // Everything below shares one try: if listen() itself rejected, the button
  // would otherwise stay enabled while doing nothing -- worse than showing the
  // fallback, because the user would just keep clicking a dead button.
  try {
    // Subscribe before invoking: the first "downloading" chunk can arrive
    // within milliseconds of the command starting.
    if (updateProgressUnlisten) { updateProgressUnlisten(); updateProgressUnlisten = null; }
    updateProgressUnlisten = await listen("update-progress", (e) => applyUpdateProgress(e.payload));

    await invoke("install_update");
    // On Windows install_update never resolves: the installer hands off to
    // NSIS with /R and the backend calls process::exit(0). If we DO get here
    // (non-Windows, or a future backend change), treat it as success.
    setUpdateStatus(t("update_installing"));
  } catch (e) {
    console.error("install_update failed", e);
    if (updateProgressUnlisten) { updateProgressUnlisten(); updateProgressUnlisten = null; }
    // Unconditional fallback: open the release page in the browser, then
    // restore the banner so the user can retry or dismiss.
    setUpdateStatus(t("update_failed_fallback"));
    setStatus("update_failed", "error", String(e));
    try { openUpdatePage(); } catch (_) { /* last resort already logged */ }
    setTimeout(resetUpdateBanner, 4000);
  }
}

async function checkForUpdate() {
  try {
    const latest = await invoke("check_update");
    if (latest) {
      $("update-version").textContent = latest;
      $("update-banner").classList.remove("hidden");
      $("update-now-btn").onclick = startUpdateInstall;
      $("update-later-btn").onclick = () => {
        $("update-banner").classList.add("hidden");
      };
    }
  } catch (e) {
    console.error("check_update failed", e);
  }
}

const THEMES = [THEME_LIGHT, THEME_DARK];
function cycleTheme() {
  // Fall back to the resolved theme rather than a hardcoded name, so an
  // unknown/legacy value in the DOM cannot strand the toggle off-cycle.
  const cur = THEMES.includes(document.body.dataset.theme)
    ? document.body.dataset.theme
    : activeTheme;
  const next = THEMES[(THEMES.indexOf(cur) + 1) % THEMES.length];
  activeTheme = next;
  document.body.dataset.theme = next;
  // Writing the choice is what makes it authoritative: from here on the OS
  // preference no longer overrides it (see the matchMedia listener above).
  localStorage.setItem(THEME_KEY, next);
  setStatus("theme_changed", null, next);
}

async function chooseDir() {
  if (!open) return;
  try {
    const picked = await open({ directory: true, defaultPath: state.outputDir });
    if (picked) {
      state.outputDir = picked;
      $("output-dir").textContent = picked;
      // Persist to localStorage for next session
      localStorage.setItem("nekodown.outputDir", picked);
      // Also save to config.json so CLI shares the same last-used directory
      try {
        const cfg = await invoke("get_config");
        cfg.defaultOutputDir = picked;
        await invoke("save_config", { cfg });
      } catch (e) {
        console.error("failed to save output dir to config", e);
      }
    }
  } catch (e) { console.error(e); }
}

async function onParse() {
  const link = $("link-input").value.trim();
  if (!link) { setStatus("parse_error", "error"); return; }
  const parseBtn = $("parse-btn");
  parseBtn.disabled = true;
  // Short in-button label (the status bar carries the full "正在解析分享链接...").
  // Combined with the CSS min-width on #parse-btn this keeps the button the
  // same width idle/parsing, so the whole link row stops jumping 88px sideways
  // every time the user hits Parse.
  parseBtn.textContent = t("parsing_short");
  $("download-btn").disabled = true;
  setStatus("parsing");
  try {
    const result = await invoke("parse_share", { link });
    if (!result.ok) {
      // Map the backend's error codes to translated, actionable messages.
      // Previously the raw code (e.g. "no_files_found") was concatenated
      // straight into the status bar, which both looked like a bug string and,
      // worse, collapsed "share needs an extraction code" into "no files
      // found" — the exact confusion behind the QQyu6 report.
      const code = result.error || "";
      const msgKey = {
        share_password_required:   "err_share_password_required",
        share_password_incorrect:  "err_share_password_incorrect",
        invalid_link:              "err_invalid_link",
        no_link:                   "err_no_link",
        no_files_found:            "no_files",
      }[code];
      if (msgKey) {
        setStatusRaw(t(msgKey), "error");
      } else {
        setStatusRaw(t("parse_failed") + (code || t("unknown")), "error");
      }
      return;
    }

    // Append new files with per-file domain tag (multi-share accumulate).
    const existingPaths = new Set(state.files.map(f => f.path));
    const newFiles = (result.files || [])
      .filter(f => !existingPaths.has(f.path))
      .map(f => ({ ...f, domain: result.domain }));
    state.files.push(...newFiles);

    // Update share info with latest parsed share.
    state.shareId = result.shareId;
    state.domain  = result.domain;
    if (result.defaultOutputDir && !state.outputDir) {
      state.outputDir = result.defaultOutputDir;
      $("output-dir").textContent = state.outputDir;
    }
    if (result.defaultConnections) state.defaultConnections = result.defaultConnections;
    if (result.maxParallelDownloads) state.maxParallelDownloads = result.maxParallelDownloads;

    if (result.info) {
      $("info-name").textContent      = result.info.name      || "—";
      $("info-owner").textContent     = result.info.owner     || "—";
      $("info-views").textContent     = result.info.views     ?? "—";
      $("info-downloads").textContent = result.info.downloads ?? "—";
    } else {
      $("info-name").textContent      = "—";
      $("info-owner").textContent     = "—";
      $("info-views").textContent     = "—";
      $("info-downloads").textContent = "—";
    }

    renderFiles();
    setStatus("parse_success", "success", state.files.length);
    $("download-btn").disabled = state.files.length === 0;

    // Clear input and auto-paste the next link from clipboard.
    $("link-input").value = "";
    await tryAutoPaste();
  } catch (e) {
    setStatusRaw(t("parse_failed") + (e?.message || e), "error");
    console.error(e);
  } finally {
    parseBtn.disabled = false;
    parseBtn.textContent = t("parse");
  }
}

function renderFiles() {
  const ul = $("files-list");
  ul.innerHTML = "";
  $("files-empty").classList.toggle("hidden", state.files.length > 0);
  state.files.forEach((f, idx) => {
    const li = document.createElement("li");
    li.className = "file-row";
    const display = f.relativePath ? `${f.relativePath}/${f.name}` : f.name;
    li.innerHTML = `
      <input type="checkbox" data-idx="${idx}" checked />
      <span class="file-name" title="${escapeHtml(display)}">${escapeHtml(display)}</span>
      <span class="file-size">${fmtSize(f.size)}</span>
    `;
    li.addEventListener("click", (e) => {
      if (e.target.tagName !== "INPUT") {
        const cb = li.querySelector("input");
        cb.checked = !cb.checked;
      }
    });
    ul.appendChild(li);
  });
}

function setAllChecked(checked) {
  document.querySelectorAll("#files-list input[type=checkbox]").forEach((cb) => (cb.checked = checked));
}

function getSelectedFiles() {
  const out = [];
  document.querySelectorAll("#files-list input[type=checkbox]").forEach((cb) => {
    if (cb.checked) out.push(state.files[Number(cb.dataset.idx)]);
  });
  return out;
}

// Build the expected output path for a file (matches PowerShell's Sanitize-FileName logic).
function buildOutputPath(file, outputDir) {
  const sanitize = (s) => s.replace(/[<>:"/\\|?*]/g, '_').replace(/\.{2,}/g, '_').replace(/[ .]+$/, '');
  const parts = [outputDir];
  if (file.relativePath) {
    parts.push(...file.relativePath.split('/').map(sanitize));
  }
  parts.push(sanitize(file.name));
  return parts.join('\\');
}

async function startSingleDownload(file) {
  const li = state.progressByPath.get(file.path);
  if (!li) return { success: false, error: "no UI row" };
  // Reset row visuals (matters for retries).
  li.classList.remove("is-done", "is-skipped");
  li.removeAttribute("title");
  const fill0 = li.querySelector(".progress-bar-fill");
  if (fill0) fill0.style.width = "0%";
  const ps = li.querySelector(".progress-status");
  ps.className = "progress-status running";
  ps.textContent = t("downloading");
  ps.dataset.i18n = "downloading";
  ps.removeAttribute("title");
  const retryBtn0 = li.querySelector(".btn-retry-file");
  if (retryBtn0) retryBtn0.classList.add("hidden");
  // Drop any stale pre-flight error so a retry starts clean.
  state.bridgeErrors.delete(file.path);

  try {
    const downloadId = await invoke("start_download", {
      file,
      domain: file.domain || state.domain,
      outputDir: state.outputDir,
      connections: state.defaultConnections,
    });

    state.activeDownloads.set(downloadId, { file, li });

    // Wire up per-file cancel button.
    li.dataset.downloadId = downloadId;
    const cancelBtn = li.querySelector(".btn-cancel-file");
    if (cancelBtn) {
      cancelBtn.classList.remove("hidden");
      cancelBtn.onclick = async () => {
        cancelBtn.disabled = true;
        // Mark as cancelling so progress events are ignored.
        state.cancelling.add(file.path);
        // Immediately freeze all visual progress — zero bar, speed, sparkline.
        const progressFill = li.querySelector(".progress-bar-fill");
        if (progressFill) progressFill.style.width = "0%";
        const meta = li.querySelector(".progress-meta");
        if (meta) meta.textContent = "";
        const sparkCanvas = li.querySelector(".spark");
        if (sparkCanvas) {
          const ctx = sparkCanvas.getContext("2d");
          ctx.clearRect(0, 0, sparkCanvas.width, sparkCanvas.height);
        }
        state.sparkData.set(file.path, []);
        state.fileProgress.delete(file.path);
        updateOverallStats();
        // Show cancelling status.
        const ps = li.querySelector(".progress-status");
        ps.textContent = t("cancelling_status");
        ps.className = "progress-status failed";
        try { await invoke("cancel_download", { id: downloadId }); }
        catch (e) { console.error("cancel file failed", e); }
      };
    }

    // Wait for the centralized listener (in onDownload) to resolve via activeDownloads.
    const result = await new Promise((resolve) => {
      const entry = state.activeDownloads.get(downloadId);
      if (entry) entry._resolve = resolve;
    });

    state.activeDownloads.delete(downloadId);
    state.cancelling.delete(file.path);

    // Switch ✕ from "cancel" to "remove row" mode.
    if (cancelBtn) wireRowRemove(cancelBtn);

    // This download was cancelled on purpose so the user could retry it —
    // don't flash failure UI / play sounds; the fresh attempt owns the row.
    if (li._restartRequested) {
      li._restartRequested = false;
      return { success: false, restarted: true };
    }

    if (state.cancelled) {
      const status = li.querySelector(".progress-status");
      status.className = "progress-status failed";
      status.textContent = t("cancelled_status");
      status.dataset.i18n = "cancelled_status";
      return { success: false, cancelled: true };
    }

    if (result.success) {
      const status = li.querySelector(".progress-status");
      status.className = "progress-status done";
      status.textContent = t("completed_status");
      status.dataset.i18n = "completed_status";
      li.querySelector(".progress-bar-fill").style.width = "100%";
      // Success — no retry affordance needed (e.g. it was shown while stalled).
      const retryBtnDone = li.querySelector(".btn-retry-file");
      if (retryBtnDone) retryBtnDone.classList.add("hidden");
      // Click a completed row to open its containing folder.
      li.classList.add("is-done");
      li.title = t("open_download_directory");
      li.addEventListener("click", (ev) => {
        if (ev.target.closest("button")) return;
        const full = buildOutputPath(file, state.outputDir);
        const dir = full.includes("\\") ? full.slice(0, full.lastIndexOf("\\")) : state.outputDir;
        invoke("open_folder", { path: dir });
      });
      playSuccessSound();
      const rect = li.getBoundingClientRect();
      fireConfetti(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (sendNotification) {
        sendNotification({ title: t("download_complete_title"), body: t("download_complete_body", file.name) });
      }
      updateOverallStats();
      return { success: true };
    } else {
      const status = li.querySelector(".progress-status");
      status.className = "progress-status failed";
      status.textContent = t("failed_status");
      status.dataset.i18n = "failed_status";
      const bridgeErr = state.bridgeErrors.get(file.path);
      state.bridgeErrors.delete(file.path);
      let errMsg;
      if (bridgeErr && bridgeErr.code === "insufficient_space") {
        const free = bridgeErr.freeGB != null ? String(bridgeErr.freeGB) : "?";
        errMsg = t("insufficient_space_detail", free, fmtSize(bridgeErr.requiredBytes));
        status.textContent = t("insufficient_space");
        status.dataset.i18n = "insufficient_space";
      } else {
        errMsg = (bridgeErr && bridgeErr.code) || result.error || (result.code ? `exit code ${result.code}` : t("unknown"));
      }
      status.title = errMsg;
      console.error("download failed", file.path, result);
      playFailSound();
      wireRowRetry(li, file);
      if (sendNotification) {
        sendNotification({ title: t("download_failed_title"), body: t("download_failed_body", file.name, errMsg) });
      }
      updateOverallStats();
      return { success: false, error: result.error || `exit code ${result.code}` };
    }
  } catch (e) {
    const status = li.querySelector(".progress-status");
    status.className = "progress-status failed";
    status.textContent = t("failed_status");
    status.dataset.i18n = "failed_status";
    const errMsg = e?.message || String(e);
    status.title = errMsg;
    console.error("download failed", file.path, e);
    playFailSound();
    wireRowRetry(li, file);
    if (sendNotification) {
      sendNotification({ title: t("download_failed_title"), body: t("download_failed_body", file.name, errMsg) });
    }
    updateOverallStats();
    return { success: false, error: e };
  }
}

// Switch a row's ✕ button into "remove this row" mode.
function wireRowRemove(btn) {
  btn.disabled = false;
  btn.title = t("remove_row");
  btn.onclick = () => {
    const row = btn.closest(".progress-row");
    if (!row) return;
    const id = row.dataset.id;
    if (id) {
      state.progressByPath.delete(id);
      state.sparkData.delete(id);
      state.fileProgress.delete(id);
      state.lastProgressTime.delete(id);
    }
    row.remove();
    if ($("progress-list").children.length === 0) $("progress-empty").classList.remove("hidden");
  };
}

// Show and wire a row's ↻ retry button after a failure.
function wireRowRetry(li, file) {
  const retryBtn = li.querySelector(".btn-retry-file");
  if (!retryBtn) return;
  retryBtn.classList.remove("hidden");
  retryBtn.title = t("retry_file");
  retryBtn.onclick = async () => {
    retryBtn.classList.add("hidden");

    // If the download is still nominally active (e.g. a stalled row), cancel
    // it first and wait for the backend to settle before restarting.
    const oldId = li.dataset.downloadId;
    if (oldId && state.activeDownloads.has(oldId)) {
      li._restartRequested = true; // tell the old continuation to stay quiet
      state.cancelling.add(file.path);
      const ps = li.querySelector(".progress-status");
      if (ps) {
        ps.textContent = t("cancelling_status");
        ps.className = "progress-status failed";
      }
      try { await invoke("cancel_download", { id: oldId }); }
      catch (e) { console.error("cancel before retry failed", e); }
      const t0 = Date.now();
      while (state.activeDownloads.has(oldId) && Date.now() - t0 < 10000) {
        await new Promise((r) => setTimeout(r, 150));
      }
      state.cancelling.delete(file.path);
    }

    // A retry outside any running batch should still look like "downloading":
    // footer cancel button + overall stats live for the duration.
    const standalone = !state.downloading;
    if (standalone) {
      state.downloading = true;
      state.cancelled = false;
      $("cancel-btn").classList.remove("hidden");
      $("cancel-btn").disabled = false;
    }
    startStallDetection();
    try {
      await startSingleDownload(file);
    } finally {
      if (standalone && state.activeDownloads.size === 0) {
        state.downloading = false;
        $("cancel-btn").classList.add("hidden");
        $("overall-stats").classList.add("hidden");
        stopStallDetection();
        // Retried file's result is not part of any batch — refresh the
        // footer summary so "成功 0，失败 1" becomes correct.
        refreshSummary();
      }
    }
  };
}

async function onCancel() {
  if (!state.downloading) return;
  state.cancelled = true;
  $("cancel-btn").disabled = true;

  // Freeze every active download UI immediately and mark them so progress
  // events are ignored (both in-flight buffered ones and any stragglers).
  state.activeDownloads.forEach((entry) => {
    if (entry.file && entry.file.path) {
      state.cancelling.add(entry.file.path);
    }
    const li = entry.li;
    if (li) {
      const fill = li.querySelector(".progress-bar-fill");
      if (fill) fill.style.width = "0%";
      const meta = li.querySelector(".progress-meta");
      if (meta) meta.textContent = "";
      const spark = li.querySelector(".spark");
      if (spark) {
        const ctx = spark.getContext("2d");
        ctx.clearRect(0, 0, spark.width, spark.height);
      }
      const id = li.dataset.id;
      if (id) state.sparkData.set(id, []);
    }
  });

  const ids = Array.from(state.activeDownloads.keys());
  await Promise.all(ids.map((id) => invoke("cancel_download", { id }).catch((e) => console.warn("cancel_download failed:", e))));
  stopStallDetection();
  $("cancel-btn").disabled = false;
}

async function onDownload() {
  let selected = getSelectedFiles();
  if (selected.length === 0) { setStatus("no_selected", "error"); return; }

  // --- Duplicate file detection (medium precision) ---
  // Check which selected files already exist at the expected output path.
  const paths = selected.map(f => buildOutputPath(f, state.outputDir));
  let exists;
  try {
    exists = await invoke("paths_exist", { paths });
  } catch (e) {
    console.error("paths_exist failed, skipping duplicate check", e);
    exists = selected.map(() => false);
  }
  const existingFiles = selected.filter((_, i) => exists[i]);
  const newFiles = selected.filter((_, i) => !exists[i]);

  if (existingFiles.length > 0 && newFiles.length === 0) {
    // All selected files already exist — show them as skipped rows.
    existingFiles.forEach((f) => appendSkippedRow(f));
    setStatus("all_exist_skip", null, existingFiles.length);
    return;
  }
  if (existingFiles.length > 0) {
    existingFiles.forEach((f) => appendSkippedRow(f));
    setStatus("file_exists_skip", null, existingFiles.length, newFiles.length);
  }
  selected = newFiles;

  state.downloading = true;
  state.cancelled = false;
  // Keep download button visible so users can append more files while downloading.
  $("download-btn").disabled = false;
  $("cancel-btn").classList.remove("hidden");
  $("cancel-btn").disabled = false;
  // Allow parsing while downloading — new files can be added to the queue.
  $("parse-btn").disabled = false;
  setStatus("downloading_count", null, selected.length);

  const progressList = $("progress-list");
  // Append new tasks instead of clearing — supports adding files while downloading.
  // Skip files that are already in the progress list (by path).
  const newSelected = selected.filter((f) => !state.progressByPath.has(f.path));
  if (newSelected.length === 0) {
    setStatus("already_in_queue", null, selected.length);
    // Don't leave the UI in "downloading" state if nothing is actually running.
    if (state.activeDownloads.size === 0) {
      state.downloading = false;
      state.cancelled = false;
      $("cancel-btn").classList.add("hidden");
      $("overall-stats").classList.add("hidden");
    }
    return;
  }
  newSelected.forEach((f) => {
    const id = f.path;
    const li = document.createElement("li");
    li.className = "progress-row";
    li.dataset.id = id;
    const name = f.relativePath ? `${f.relativePath}/${f.name}` : f.name;
    li.innerHTML = `
      <div class="row-top">
        <span class="progress-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
        <span class="progress-meta">${fmtSize(f.size)}</span>
        <span class="progress-status running" data-i18n="queued">${t("queued")}</span>
        <canvas class="spark" width="64" height="18"></canvas>
        <button class="btn-retry-file hidden" title="${t('retry_file')}">↻</button>
        <button class="btn-cancel-file hidden" title="${t('cancel_file')}">✕</button>
      </div>
      <div class="progress-bar">
        <div class="progress-bar-fill"></div>
      </div>
    `;
    progressList.appendChild(li);
    li._file = f;
    state.progressByPath.set(id, li);
    state.sparkData.set(id, []);
    state.lastProgressTime.set(id, Date.now());
  });
  $("progress-empty").classList.add("hidden");

  // Start stall detection timer.
  startStallDetection();

  // Bounded concurrency: each file spawns its own powershell.exe + aria2c pair,
  // so an unbounded Promise.all over a 50-file share would fork 100 processes at
  // once (multi-GB RSS, minutes of cold-start thrash). Cap the in-flight count.
  const limit = Math.max(1, Number(state.maxParallelDownloads) || DEFAULT_MAX_PARALLEL);
  const results = await mapWithConcurrency(newSelected, limit, (f) => startSingleDownload(f));

  stopStallDetection();
  state.downloading = false;
  state.cancelled = false;
  state.cancelling.clear();
  $("cancel-btn").classList.add("hidden");
  $("overall-stats").classList.add("hidden");
  $("download-btn").disabled = getSelectedFiles().length === 0;
  $("parse-btn").disabled = false;
  // Recompute the summary from actual row states, so earlier batches and
  // any retries that landed during this batch are reflected correctly.
  refreshSummary();
}

// Recompute the footer summary ("完成：成功 x，失败 y") from the live row
// states, excluding skipped rows. Used at batch end and after retries.
function refreshSummary() {
  const rows = $("progress-list").querySelectorAll(".progress-row:not(.is-skipped)");
  let success = 0, failed = 0;
  rows.forEach((r) => {
    const ps = r.querySelector(".progress-status");
    if (!ps) return;
    if (ps.classList.contains("done")) success++;
    else if (ps.classList.contains("failed")) failed++;
  });
  if (success + failed === 0) return;
  setStatus("completed", failed > 0 ? "error" : "success", success, failed);
}

// Append a grayed-out "skipped, already on disk" row for a duplicate file.
function appendSkippedRow(f) {
  const progressList = $("progress-list");
  const id = f.path;
  if (progressList.querySelector(`[data-id="${CSS.escape(id)}"]`)) return;
  const li = document.createElement("li");
  li.className = "progress-row is-skipped";
  li.dataset.id = id;
  const name = f.relativePath ? `${f.relativePath}/${f.name}` : f.name;
  li.innerHTML = `
    <div class="row-top">
      <span class="progress-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>
      <span class="progress-meta">${fmtSize(f.size)}</span>
      <span class="progress-status skipped" title="${t('already_exists')}">${t("skipped_status")}</span>
      <span></span>
      <span></span>
      <button class="btn-cancel-file" title="${t('remove_row')}">✕</button>
    </div>
    <div class="progress-bar">
      <div class="progress-bar-fill" style="width:100%"></div>
    </div>
  `;
  wireRowRemove(li.querySelector(".btn-cancel-file"));
  progressList.appendChild(li);
  $("progress-empty").classList.add("hidden");
}

// Aggregate total % / combined speed across all running downloads.
function updateOverallStats() {
  const el = $("overall-stats");
  if (!el) return;
  if (!state.downloading || state.activeDownloads.size === 0) {
    el.classList.add("hidden");
    return;
  }
  let cur = 0, total = 0, speed = 0;
  state.fileProgress.forEach((v, path) => {
    const row = state.progressByPath.get(path);
    const ps = row?.querySelector(".progress-status");
    if (!ps || !ps.classList.contains("running")) return;
    cur += v.cur; total += v.total; speed += v.speed;
  });
  const pct = total > 0 ? Math.floor((cur / total) * 100) : 0;
  // ETA from the aggregate numbers we already have. The lang key existed from
  // day one but was never rendered — on a 4.5 GB iso the user could only watch
  // a percentage crawl with no sense of how long was left. Hidden while speed
  // is 0 (start of transfer / stall) to avoid showing a bogus "∞"/jumping 0s.
  const eta = (speed > 0 && total > cur)
    ? ` • ${t("eta")} ${fmtDuration((total - cur) / speed)}`
    : "";
  el.textContent = `${t("total_progress")} ${pct}% • ${fmtSpeed(speed)}${eta}`;
  el.classList.remove("hidden");
}

function onDownloadEvent(payload) {
  if (!payload || !payload.event) return;
  if (payload.event === "error") {
    // Structured pre-flight failures from the bridge (e.g. insufficient disk
    // space) arrive before any progress event. Stash them so the failure
    // branch can show a real reason instead of a bare exit code.
    if (payload.filePath) state.bridgeErrors.set(payload.filePath, payload);
    return;
  }
  if (payload.event === "progress") {
    // Ignore progress for files that have been cancelled (per-file or global).
    if (state.cancelling.has(payload.filePath)) return;
    if (state.cancelled) return;
    const row = state.progressByPath.get(payload.filePath);
    if (!row) return;
    const total = Number(payload.total) || 0;
    const cur   = Number(payload.current) || 0;
    const speed = Number(payload.speed) || 0;
    const pct   = total > 0 ? Math.min(100, (cur / total) * 100) : 0;
    row.querySelector(".progress-bar-fill").style.width = pct.toFixed(1) + "%";
    const meta = `${fmtSize(cur)} / ${fmtSize(total)} • ${fmtSpeed(speed)}`;
    row.querySelector(".progress-meta").textContent = meta;
    state.fileProgress.set(payload.filePath, { cur, total, speed });
    updateOverallStats();

    // Reset stall timer for this file.
    state.lastProgressTime.set(payload.filePath, Date.now());
    // Clear any previous stalled warning if it exists.
    const ps = row.querySelector(".progress-status");
    if (ps && ps.dataset.i18n === "stalled_status") {
      ps.textContent = t("downloading");
      ps.dataset.i18n = "downloading";
      ps.classList.remove("stalled");
      ps.removeAttribute("title");
    }

    const id = row.dataset.id;
    const arr = state.sparkData.get(id);
    if (arr) {
      arr.push(speed);
      if (arr.length > 60) arr.shift();
      const canvas = row.querySelector(".spark");
      if (canvas) drawSparkline(canvas, arr);
    }
  }
}

// Stall detection: mark files as "stalled" if no progress event for 30s.
function startStallDetection() {
  if (state.stalledCheckInterval) return;
  state.stalledCheckInterval = setInterval(() => {
    const now = Date.now();
    state.lastProgressTime.forEach((ts, path) => {
      // One bad row must not abort the whole sweep — an exception here used to
      // silently disable stall detection for every remaining file.
      try {
      const row = state.progressByPath.get(path);
      if (!row) return;
      const ps = row.querySelector(".progress-status");
      if (!ps) return;
      // Skip already terminal states.
      if (ps.classList.contains("done") || ps.classList.contains("failed")) return;
      // Skip cancelled.
      if (state.cancelling.has(path) || state.cancelled) return;
      const elapsed = now - ts;
      if (elapsed > 30000 && ps.dataset.i18n !== "stalled_status") {
        ps.textContent = t("stalled_status");
        ps.dataset.i18n = "stalled_status";
        ps.classList.add("stalled");
        // Offer an obvious way out: a ↻ on the stalled row restarts the
        // download (cancel-then-retry), so users don't have to discover
        // the ✕-then-retry dance themselves.
        ps.title = `${t("stalled_status")} · ↻ ${t("retry_file")}`;
        if (row._file) wireRowRetry(row, row._file);
      }
      } catch (err) {
        console.error("[stall-detection] row scan failed:", path, err);
      }
    });
  }, 5000);
}

function stopStallDetection() {
  if (state.stalledCheckInterval) {
    clearInterval(state.stalledCheckInterval);
    state.stalledCheckInterval = null;
  }
}

function drawSparkline(canvas, data) {
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 64;
  const cssH = canvas.clientHeight || 18;
  if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) {
    canvas.width = cssW * dpr;
    canvas.height = cssH * dpr;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  if (!data || data.length < 2) return;
  const max = Math.max(...data, 1);
  const step = cssW / (data.length - 1);

  ctx.beginPath();
  const firstY = cssH - (data[0] / max) * cssH;
  ctx.moveTo(0, firstY);
  for (let i = 1; i < data.length; i++) {
    ctx.lineTo(i * step, cssH - (data[i] / max) * cssH);
  }
  // Read from <body> so the active theme's accent is used (see fireConfetti).
  const accent = getComputedStyle(document.body).getPropertyValue("--accent").trim() || "#ad4b6c";
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.5;
  ctx.lineJoin = "round";
  ctx.stroke();

  ctx.lineTo((data.length - 1) * step, cssH);
  ctx.lineTo(0, cssH);
  ctx.closePath();
  ctx.fillStyle = accent + "20";
  ctx.fill();
}

/* ===== Clipboard auto-fill ===== */
let lastPasteAttempt = 0;
function looksLikeLink(text) {
  return /https?:\/\//.test(text) &&
    (text.includes("nekogal.top") || /\/s\/[a-zA-Z0-9]{4,8}(\/|$|[?#])/.test(text) || text.includes("home?path=cloudreve%3A"));
}
async function tryAutoPaste() {
  if (!readText) return;
  if (document.visibilityState !== "visible") return;
  const now = Date.now();
  if (now - lastPasteAttempt < 3000) return;
  lastPasteAttempt = now;
  const input = $("link-input");
  if (input.value.trim()) return;
  try {
    const text = await readText();
    if (!text || !looksLikeLink(text)) return;
    input.value = text.trim();
    // Visual feedback: flash the input, then remove animation class.
    input.classList.add("flash");
    setTimeout(() => input.classList.remove("flash"), 1500);
    setStatus("auto_paste_ok", "success");
  } catch (e) { console.warn("Auto-paste failed:", e); }
}

/* ===== Clear completed progress ===== */
function clearCompletedProgress() {
  const list = $("progress-list");
  const items = list.querySelectorAll(".progress-row");
  let cleared = 0;
  items.forEach(li => {
    const statusEl = li.querySelector(".progress-status");
    if (!statusEl) return;
    const isTerminal = statusEl.classList.contains("done") || statusEl.classList.contains("failed");
    if (!isTerminal) return;
    const id = li.dataset.id;
    if (id) {
      state.progressByPath.delete(id);
      state.sparkData.delete(id);
      state.fileProgress.delete(id);
      state.lastProgressTime.delete(id);
      // Tidy stale entry from activeDownloads if any.
      if (state.activeDownloads.size > 0) {
        const stale = [...state.activeDownloads].find(([, e]) => e.file && e.file.path === id);
        if (stale) state.activeDownloads.delete(stale[0]);
      }
    }
    li.remove();
    cleared++;
  });
  // Show empty placeholder if nothing left.
  if (list.children.length === 0) {
    $("progress-empty").classList.remove("hidden");
  }
  if (cleared > 0) {
    setStatus("progress_cleared", "success", cleared);
  }
}

/* ===== Settings modal ===== */
async function openSettings() {
  let cfg = {};
  try { cfg = await invoke("get_config"); } catch (e) { console.error(e); }
  $("cfg-language").value      = cfg.language || i18nLang;
  $("cfg-connections").value   = cfg.defaultConnections ?? 16;
  $("cfg-maxParallel").value   = cfg.maxParallelDownloads ?? DEFAULT_MAX_PARALLEL;
  $("cfg-autoRetry").checked   = cfg.autoRetry ?? true;
  $("cfg-maxRetries").value    = cfg.maxRetries ?? 3;
  $("cfg-checkDiskSpace").checked = cfg.checkDiskSpace ?? true;
  $("cfg-minFreeSpace").value  = cfg.minFreeSpaceGB ?? 2;
  $("cfg-proxy").value         = cfg.proxy || "";
  $("cfg-closeAction").value   = cfg.closeAction || "ask";
  $("cfg-sound").checked       = cfg.soundEnabled ?? true;
  $("settings-msg").textContent = "";
  $("settings-overlay").classList.add("active");
  enterModal($("settings-overlay"), "cfg-language");
}
function closeSettings() {
  $("settings-overlay").classList.remove("active");
  exitModal();
}
async function applySettings() {
  // Merge onto the existing config so unrelated fields (e.g. rememberCloseAction
  // set by the exit dialog) are preserved instead of being silently rewritten.
  let prev = {};
  try { prev = await invoke("get_config"); } catch (e) { console.error(e); }
  const cfg = Object.assign({}, prev, {
    language: $("cfg-language").value,
    defaultOutputDir: state.outputDir,
    defaultConnections: Number($("cfg-connections").value) || 16,
    maxParallelDownloads: Number($("cfg-maxParallel").value) || DEFAULT_MAX_PARALLEL,
    autoRetry: $("cfg-autoRetry").checked,
    maxRetries: Number($("cfg-maxRetries").value) || 3,
    checkDiskSpace: $("cfg-checkDiskSpace").checked,
    minFreeSpaceGB: Number($("cfg-minFreeSpace").value) || 2,
    proxy: $("cfg-proxy").value.trim(),
    closeAction: $("cfg-closeAction").value || "ask",
    soundEnabled: $("cfg-sound").checked,
    logEnabled: prev.logEnabled ?? true,
  });
  try {
    await invoke("save_config", { cfg });
    state.defaultConnections = cfg.defaultConnections;
    state.maxParallelDownloads = cfg.maxParallelDownloads;
    soundEnabled = cfg.soundEnabled ?? true;
    const chosenLang = cfg.language;
    if (chosenLang !== i18nLang) {
      await switchLanguage(chosenLang);
    }
    $("settings-msg").textContent = t("save_settings");
    $("settings-msg").style.color = ""; // reset from previous error red
  } catch (e) {
    $("settings-msg").textContent = "Error: " + (e?.message || e);
    $("settings-msg").style.color = "var(--danger)";
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
}

window.addEventListener("DOMContentLoaded", init);
