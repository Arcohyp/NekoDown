use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::Duration;
use std::sync::{
    atomic::{AtomicU32, Ordering},
    Arc, OnceLock,
};
use parking_lot::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::UpdaterExt;

// ==================== Embedded Resources ====================
// PowerShell scripts and language pack are compiled into the binary so that
// the GUI can run from a single exe without any side-car files.
//
// Green-first strategy: try to extract next to the exe (portable / USB mode).
// If the exe directory is read-only (e.g. Program Files), fall back to
// %LOCALAPPDATA%\NekoDown.

const CORE_PS1:      &str = include_str!("../../../lib/core.ps1");
const I18N_PS1:      &str = include_str!("../../../lib/i18n.ps1");
const LOG_PS1:       &str = include_str!("../../../lib/log.ps1");
const BRIDGE_PS1:    &str = include_str!("../../../lib/tauri-bridge.ps1");
const LANG_JSON:     &str = include_str!("../../../lang.json");

fn get_local_app_data_dir() -> anyhow::Result<PathBuf> {
    let local = std::env::var("LOCALAPPDATA")
        .map_err(|_| anyhow::anyhow!("无法获取 LOCALAPPDATA 环境变量"))?;
    Ok(PathBuf::from(local).join("NekoDown"))
}

/// Write all embedded resources into `root`.
fn extract_resources_to(root: &std::path::Path) -> anyhow::Result<()> {
    let lib_dir = root.join("lib");

    let scripts = [
        ("core.ps1", CORE_PS1),
        ("i18n.ps1", I18N_PS1),
        ("log.ps1", LOG_PS1),
        ("tauri-bridge.ps1", BRIDGE_PS1),
    ];

    for (name, content) in scripts {
        let path = lib_dir.join(name);
        let needs_write = if path.exists() {
            let existing = std::fs::read_to_string(&path).unwrap_or_default();
            existing != content
        } else {
            true
        };
        if needs_write {
            std::fs::create_dir_all(&lib_dir)?;
            std::fs::write(&path, content)?;
        }
    }

    // lang.json
    let lang_path = root.join("lang.json");
    let needs_write = if lang_path.exists() {
        let existing = std::fs::read_to_string(&lang_path).unwrap_or_default();
        let existing_clean = if existing.starts_with('\u{feff}') {
            existing[3..].to_string()
        } else {
            existing
        };
        existing_clean != LANG_JSON
    } else {
        true
    };
    if needs_write {
        std::fs::write(&lang_path, LANG_JSON)?;
    }

    Ok(())
}

/// Try to write a test file next to the exe to see if the directory is writable.
fn is_dir_writable(path: &std::path::Path) -> bool {
    let probe = path.join("._nekodown_writable_test");
    match std::fs::write(&probe, b"1") {
        Ok(_) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// Extract embedded scripts/lang.json so the app can run standalone.
///
/// Priority:
///   1. Next to the exe if the directory is writable (green / portable mode).
///   2. %LOCALAPPDATA%\NekoDown (fallback for read-only installs).
fn ensure_resources_extracted() -> anyhow::Result<PathBuf> {
    // Try green mode first.
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            if is_dir_writable(exe_dir) {
                extract_resources_to(exe_dir)?;
                return Ok(exe_dir.to_path_buf());
            }
        }
    }

    // Fallback to LOCALAPPDATA.
    let app_dir = get_local_app_data_dir()?;
    extract_resources_to(&app_dir)?;
    Ok(app_dir)
}

fn find_project_root() -> anyhow::Result<PathBuf> {
    // Walk upward from the running exe and the current working directory
    // looking for `lib/core.ps1`.
    // Covers four layouts:
    //   1. Dev / portable / NSIS side-by-side:  exe 旁边直接有 lib/
    //   2. Tauri bundled resources/:             exe 旁边有 resources/lib/
    //   3. Source checkout:                      exe 在 gui-tauri/src-tauri/target/
    //                                             向上走到项目根目录
    //   4. Single-exe fallback:                  resources extracted to %LOCALAPPDATA%\NekoDown
    let mut starts: Vec<PathBuf> = Vec::new();
    if let Ok(p) = std::env::current_exe() {
        if let Some(d) = p.parent() { starts.push(d.to_path_buf()); }
    }
    if let Ok(p) = std::env::current_dir() { starts.push(p); }
    for start in starts {
        let mut cur = start.clone();
        for _ in 0..8 {
            // Layout 1: direct
            if cur.join("lib").join("core.ps1").exists() {
                return Ok(cur);
            }
            // Layout 2: Tauri resources/ subdir (NSIS installer default)
            if cur.join("resources").join("lib").join("core.ps1").exists() {
                return Ok(cur.join("resources"));
            }
            if !cur.pop() { break; }
        }
    }
    // Layout 4: fallback to extracted resources in LOCALAPPDATA
    if let Ok(app_dir) = get_local_app_data_dir() {
        if app_dir.join("lib").join("core.ps1").exists() {
            return Ok(app_dir);
        }
    }
    Err(anyhow::anyhow!(
        "找不到 NekoDown 核心文件 lib/core.ps1。\\n\\n\
        可能原因：\\n\
        1. 你移动了 nekodown-gui.exe 但没有把 lib/ 文件夹一起移动\\n\
        2. 使用的是便携版 zip，但没有完整解压\\n\
        3. 使用的是安装包，但安装目录被手动修改过\\n\\n\
        解决方案：\\n\
        • 确保 nekodown-gui.exe 旁边有 lib/ 文件夹\\n\
        • 或重新下载完整安装包 / 便携 zip 并完整解压"
    ))
}

fn bridge_path() -> Result<PathBuf, String> {
    let root = find_project_root().map_err(|e| e.to_string())?;
    Ok(root.join("lib").join("tauri-bridge.ps1"))
}

// ==================== Download Manager ====================

#[derive(Debug)]
struct DownloadManager {
    next_id: AtomicU32,
    processes: Mutex<HashMap<u32, std::process::Child>>,
    finished_ids: Mutex<HashSet<u32>>,
}

impl DownloadManager {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            next_id: AtomicU32::new(1),
            processes: Mutex::new(HashMap::new()),
            finished_ids: Mutex::new(HashSet::new()),
        })
    }

    fn register(&self, child: std::process::Child) -> u32 {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        self.processes.lock().insert(id, child);
        id
    }

    fn unregister(&self, id: u32) -> Option<std::process::Child> {
        self.processes.lock().remove(&id)
    }

    fn cancel(&self, id: u32) {
        let Some(mut child) = self.processes.lock().remove(&id) else {
            // Already finished or never existed — nothing to do.
            return;
        };
        let pid = child.id();
        // Spawn a thread to do the heavy lifting so we don't block the async runtime.
        std::thread::spawn(move || {
            // Kill the entire process tree (PowerShell + aria2c) via taskkill.
            let mut cmd = Command::new("taskkill");
            cmd.args(["/T", "/F", "/PID", &pid.to_string()]);
            set_no_window(&mut cmd);
            let _ = cmd.output();
            // Reap the zombie process.
            let _ = child.wait();
        });
    }

    fn cancel_all(&self) {
        let ids: Vec<u32> = self.processes.lock().keys().cloned().collect();
        for id in ids {
            self.cancel(id);
        }
    }

    fn try_emit_finished(&self, id: u32, app: &AppHandle, payload: Value) {
        let mut finished = self.finished_ids.lock();
        if finished.insert(id) {
            let _ = app.emit("download-finished", payload);
        }
    }
}

static MANAGER: OnceLock<Arc<DownloadManager>> = OnceLock::new();

/// Prevent console window popup on Windows (CREATE_NO_WINDOW).
#[cfg(target_os = "windows")]
fn set_no_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x08000000);
}

#[cfg(not(target_os = "windows"))]
fn set_no_window(_cmd: &mut Command) {}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppConfig {
    #[serde(default = "default_output_dir")]
    default_output_dir: String,
    #[serde(default = "default_connections")]
    default_connections: u32,
    #[serde(default = "default_max_parallel")]
    max_parallel_downloads: u32,
    #[serde(default = "default_auto_retry")]
    auto_retry: bool,
    #[serde(default = "default_max_retries")]
    max_retries: u32,
    #[serde(default = "default_log_enabled")]
    log_enabled: bool,
    #[serde(default = "default_check_disk_space")]
    check_disk_space: bool,
    #[serde(default = "default_min_free_space_gb")]
    min_free_space_gb: u32,
    #[serde(default)]
    proxy: String,
    #[serde(default = "default_language")]
    language: String,
    #[serde(default = "default_sound_enabled")]
    sound_enabled: bool,
    #[serde(default = "default_close_action")]
    close_action: String,
    #[serde(default = "default_remember_close_action")]
    remember_close_action: bool,
}

impl AppConfig {
    fn with_root(root: &std::path::Path) -> Self {
        Self {
            default_output_dir: root.join("downloads").to_string_lossy().to_string(),
            default_connections: 16,
            max_parallel_downloads: default_max_parallel(),
            auto_retry: true,
            max_retries: 3,
            log_enabled: true,
            check_disk_space: true,
            min_free_space_gb: 2,
            proxy: String::new(),
            language: "auto".to_string(),
            sound_enabled: true,
            close_action: "ask".to_string(),
            remember_close_action: false,
        }
    }
}

fn default_output_dir() -> String {
    find_project_root()
        .map(|r| r.join("downloads").to_string_lossy().to_string())
        .unwrap_or_else(|_| "downloads".to_string())
}

fn default_connections() -> u32 { 16 }
fn default_max_parallel() -> u32 { 3 }
fn default_auto_retry() -> bool { true }
fn default_max_retries() -> u32 { 3 }
fn default_log_enabled() -> bool { true }
fn default_check_disk_space() -> bool { true }
fn default_min_free_space_gb() -> u32 { 2 }
fn default_language() -> String { "auto".to_string() }
fn default_sound_enabled() -> bool { true }
fn default_close_action() -> String { "ask".to_string() }
fn default_remember_close_action() -> bool { false }

// ==================== Input Validation ====================

/// Reject arguments that contain control characters or shell metacharacters
/// that could be misinterpreted by PowerShell's parser.
fn validate_safe_arg(arg: &str) -> Result<(), String> {
    if arg.is_empty() {
        return Err("参数不能为空".to_string());
    }
    for c in arg.chars() {
        match c {
            '\0' | '\n' | '\r' | '\t' => {
                return Err(format!("参数包含非法控制字符: U+{:04X}", c as u32));
            }
            _ => {}
        }
    }
    Ok(())
}

/// Validate that a path does not contain path-traversal sequences.
fn validate_path_safe(path: &str) -> Result<(), String> {
    validate_safe_arg(path)?;
    // Reject Windows-style traversal (..\) and Unix-style (../)
    if path.contains("..") {
        return Err("路径不能包含父目录引用 (..)".to_string());
    }
    Ok(())
}

/// Validate that a string looks like a reasonable URL.
fn validate_url_safe(url: &str) -> Result<(), String> {
    validate_safe_arg(url)?;
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("URL 必须以 http:// 或 https:// 开头".to_string());
    }
    Ok(())
}

/// Resolve a share link into its file list.
///
/// MUST be `async` + `spawn_blocking`. A plain sync command is dispatched
/// inline by the IPC handler (tauri-macros `body_blocking`), and on Windows
/// that handler runs on the UI thread. The bridge spawns PowerShell and waits
/// on `cmd.output()` for the whole round-trip — measured 2.3-4.9s on a live
/// share — during which the window message pump cannot run. The user sees the
/// app "freeze" (and Windows may flag it Not Responding) the moment they click
/// anywhere, exactly matching the reported symptom.
///
/// `spawn_blocking` (not merely `async`) matters: the body is a blocking wait,
/// so running it on a tokio worker would starve the async tasks that share that
/// pool — notably the updater's chunked download. This mirrors `start_download`,
/// which likewise offloads child-process work off the command thread.
#[tauri::command]
async fn parse_share(link: String) -> Result<Value, String> {
    // Cheap validation up front so a bad link fails fast without spawning.
    validate_url_safe(&link)?;
    let bridge = bridge_path()?;
    let bridge = bridge.to_str().ok_or("bad bridge path")?.to_string();

    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new("powershell");
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy", "Bypass",
            "-File", &bridge,
            "-Action", "parse",
            "-ShareLink", &link,
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
        set_no_window(&mut cmd);
        let output = cmd.output()
            .map_err(|e| format!("failed to spawn powershell: {}", e))?;

        let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
        let stderr = String::from_utf8_lossy(&output.stderr).into_owned();

        // The bridge prints exactly one JSON line on stdout. Take the last
        // non-empty line so any unexpected chatter doesn't trip the parser.
        let payload = stdout
            .lines()
            .filter(|l| !l.trim().is_empty())
            .last()
            .ok_or_else(|| format!("empty stdout. stderr=\n{}", stderr))?;
        serde_json::from_str::<Value>(payload).map_err(|e| {
            format!("invalid JSON from bridge: {}\npayload={}\nstderr={}", e, payload, stderr)
        })
    })
    .await
    .map_err(|e| format!("parse task panicked: {}", e))?
}

#[tauri::command]
async fn start_download(
    app: AppHandle,
    file: Value,
    domain: String,
    output_dir: String,
    connections: Option<u32>,
) -> Result<u32, String> {
    let manager = MANAGER.get().ok_or("download manager not initialized")?;
    let bridge = bridge_path()?;
    let path = file.get("path").and_then(|v| v.as_str()).ok_or("missing file.path")?.to_string();
    let size = file.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
    let rel = file.get("relativePath").and_then(|v| v.as_str()).unwrap_or("").to_string();

    validate_path_safe(&path)?;
    if !rel.is_empty() {
        validate_path_safe(&rel)?;
    }
    validate_url_safe(&domain)?;
    validate_path_safe(&output_dir)?;

    let conn = connections.unwrap_or(0).to_string();

    let mut cmd = Command::new("powershell");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy", "Bypass",
        "-File", bridge.to_str().ok_or("bad bridge path")?,
        "-Action", "download",
        "-FilePath", &path,
        "-FileSize", &size.to_string(),
        "-RelativePath", &rel,
        "-Domain", &domain,
        "-OutputDir", &output_dir,
        "-Connections", &conn,
    ])
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    set_no_window(&mut cmd);
    let mut child = cmd.spawn()
        .map_err(|e| format!("failed to spawn: {}", e))?;

    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take().ok_or("no stderr")?;
    let app_out = app.clone();
    let app_err = app.clone();

    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            match line {
                Ok(line) => {
                    if !line.trim().is_empty() {
                        if let Ok(json) = serde_json::from_str::<Value>(&line) {
                            let _ = app_out.emit("download-event", json);
                        }
                    }
                }
                Err(e) => {
                    eprintln!("[stdout] reader error (progress events may stall): {}", e);
                    break;
                }
            }
        }
    });
    std::thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines() {
            match line {
                Ok(line) => {
                    if !line.trim().is_empty() {
                        let _ = app_err.emit("download-log", serde_json::json!({"line": line}));
                    }
                }
                Err(e) => {
                    eprintln!("[stderr] reader error: {}", e);
                    break;
                }
            }
        }
    });

    let id = manager.register(child);
    let download_id = id;

    // Wait for the child in a background thread so the command returns immediately.
    let manager_clone = manager.clone();
    let app_clone = app.clone();
    std::thread::spawn(move || {
        let payload = if let Some(mut child) = manager_clone.unregister(download_id) {
            match child.wait() {
                Ok(status) if status.success() => {
                    serde_json::json!({ "downloadId": download_id, "success": true })
                }
                Ok(status) => {
                    serde_json::json!({ "downloadId": download_id, "success": false, "code": status.code() })
                }
                Err(e) => {
                    serde_json::json!({ "downloadId": download_id, "success": false, "error": e.to_string() })
                }
            }
        } else {
            serde_json::json!({ "downloadId": download_id, "success": false, "cancelled": true })
        };
        manager_clone.try_emit_finished(download_id, &app_clone, payload);
    });

    Ok(id)
}

#[tauri::command]
async fn cancel_download(app: AppHandle, id: u32) -> Result<(), String> {
    let manager = MANAGER.get().ok_or("download manager not initialized")?;
    manager.cancel(id);
    // Emit a finished event so the frontend always resolves its wait-loop,
    // even if the background wait-thread already unregistered the child.
    manager.try_emit_finished(
        id,
        &app,
        serde_json::json!({ "downloadId": id, "success": false, "cancelled": true }),
    );
    Ok(())
}

#[tauri::command]
fn get_default_output_dir() -> Result<String, String> {
    let root = find_project_root().map_err(|e| e.to_string())?;
    Ok(root.join("downloads").to_string_lossy().to_string())
}

#[tauri::command]
fn open_folder(path: String) -> Result<(), String> {
    let meta = std::fs::metadata(&path).map_err(|e| format!("无法访问路径: {}", e))?;
    if !meta.is_dir() {
        return Err("路径不是目录".to_string());
    }
    Command::new("explorer")
        .arg(&path)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn paths_exist(paths: Vec<String>) -> Vec<bool> {
    paths.iter().map(|p| std::path::Path::new(p).exists()).collect()
}

#[tauri::command]
/// Read a text file and strip UTF-8 BOM if present.
fn read_utf8_file(path: &std::path::Path) -> Result<String, String> {
    let mut raw = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    if raw.starts_with('\u{feff}') {
        raw = raw[3..].to_string();
    }
    Ok(raw)
}

#[tauri::command]
fn get_config() -> Result<Value, String> {
    let root = find_project_root().map_err(|e| e.to_string())?;
    let cfg_path = root.join("config.json");
    eprintln!("[get_config] path={:?}", cfg_path);
    if !cfg_path.exists() {
        eprintln!("[get_config] file not found, returning default config");
        let cfg = AppConfig::with_root(&root);
        return serde_json::to_value(&cfg).map_err(|e| e.to_string());
    }
    let raw = read_utf8_file(&cfg_path)?;
    eprintln!("[get_config] read {} bytes", raw.len());
    if raw.trim().is_empty() {
        eprintln!("[get_config] file empty, returning default config");
        let cfg = AppConfig::with_root(&root);
        return serde_json::to_value(&cfg).map_err(|e| e.to_string());
    }
    let cfg: AppConfig = serde_json::from_str(&raw).map_err(|e| {
        eprintln!("[get_config] JSON parse error: {}", e);
        format!("配置格式无效: {}", e)
    })?;
    serde_json::to_value(&cfg).map_err(|e| e.to_string())
}

#[tauri::command]
fn save_config(cfg: Value) -> Result<(), String> {
    let root = find_project_root().map_err(|e| e.to_string())?;
    let cfg_path = root.join("config.json");
    // Validate against schema before writing.
    let _validated: AppConfig = serde_json::from_value(cfg.clone())
        .map_err(|e| format!("配置格式无效: {}", e))?;
    let pretty = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
    std::fs::write(&cfg_path, pretty).map_err(|e| e.to_string())?;
    Ok(())
}

static AUTO_LANG: OnceLock<String> = OnceLock::new();

fn detect_auto_language() -> String {
    // 1. Linux / macOS: LANG / LANGUAGE env vars
    if let Ok(l) = std::env::var("LANG") {
        if l.to_lowercase().starts_with("zh") {
            return "zh-CN".to_string();
        }
    }
    if let Ok(l) = std::env::var("LANGUAGE") {
        if l.to_lowercase().starts_with("zh") {
            return "zh-CN".to_string();
        }
    }
    // 2. Windows: PowerShell Get-UICulture is reliable where env vars are empty
    #[cfg(target_os = "windows")]
    {
        if let Ok(output) = std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", "(Get-UICulture).Name"])
            .output()
        {
            let locale = String::from_utf8_lossy(&output.stdout)
                .trim()
                .to_lowercase();
            if locale.starts_with("zh") {
                return "zh-CN".to_string();
            }
        }
    }
    "en-US".to_string()
}

fn resolve_language(lang: &str) -> String {
    if lang == "auto" || lang.is_empty() {
        AUTO_LANG.get_or_init(detect_auto_language).clone()
    } else {
        lang.to_string()
    }
}

#[tauri::command]
fn get_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

// ---------------------------------------------------------------------------
// In-app updater
//
// Design notes are in docs/UPDATE_STRATEGY.md. The two facts that shape this
// code:
//
// 1. tauri-plugin-updater 2.10.1 compiles reqwest with default-features = false
//    and only ["json", "stream"], so reqwest's "system-proxy" feature is OFF.
//    Its proxy matcher therefore reads environment variables ONLY and ignores
//    the Windows system proxy. Users on Clash-style system-proxy setups would
//    fail silently (a timeout, not an error), so we read
//    HKCU\...\Internet Settings ourselves and pass it to the builder.
//
// 2. install_update uses the plugin's own download_and_install, which verifies
//    the minisign signature in memory BEFORE writing anything to disk. This is
//    deliberately NOT the pre-v3.4.2 hand-rolled path, which skipped
//    verification entirely and executed a file from a predictable %TEMP% path.
// ---------------------------------------------------------------------------

#[cfg(windows)]
const INTERNET_SETTINGS_SUBKEY: &str =
    "Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";

/// Read a DWORD from HKCU\<INTERNET_SETTINGS_SUBKEY>.
#[cfg(windows)]
fn reg_read_dword(value_name: &str) -> Option<u32> {
    use windows_sys::core::PCWSTR;
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY_CURRENT_USER, KEY_QUERY_VALUE,
        KEY_WOW64_64KEY, REG_DWORD,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    let subkey = wide(INTERNET_SETTINGS_SUBKEY);
    let name = wide(value_name);
    unsafe {
        let mut hkey = std::ptr::null_mut();
        // KEY_WOW64_64KEY: a 32-bit build must still see the 64-bit view, where
        // Windows actually stores these values.
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr() as PCWSTR,
            0,
            KEY_QUERY_VALUE | KEY_WOW64_64KEY,
            &mut hkey,
        ) != ERROR_SUCCESS
        {
            return None;
        }
        let mut kind: u32 = 0;
        let mut buf = [0u8; 4];
        let mut len = buf.len() as u32;
        let status = RegQueryValueExW(
            hkey,
            name.as_ptr() as PCWSTR,
            std::ptr::null(),
            &mut kind,
            buf.as_mut_ptr(),
            &mut len,
        );
        RegCloseKey(hkey);
        if status == ERROR_SUCCESS && kind == REG_DWORD && len == 4 {
            Some(u32::from_le_bytes(buf))
        } else {
            None
        }
    }
}

/// Read a string (REG_SZ / REG_EXPAND_SZ) from HKCU\<INTERNET_SETTINGS_SUBKEY>.
#[cfg(windows)]
fn reg_read_string(value_name: &str) -> Option<String> {
    use windows_sys::core::PCWSTR;
    use windows_sys::Win32::Foundation::{ERROR_MORE_DATA, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegOpenKeyExW, RegQueryValueExW, HKEY_CURRENT_USER, KEY_QUERY_VALUE,
        KEY_WOW64_64KEY, REG_EXPAND_SZ, REG_SZ,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    let subkey = wide(INTERNET_SETTINGS_SUBKEY);
    let name = wide(value_name);
    unsafe {
        let mut hkey = std::ptr::null_mut();
        if RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr() as PCWSTR,
            0,
            KEY_QUERY_VALUE | KEY_WOW64_64KEY,
            &mut hkey,
        ) != ERROR_SUCCESS
        {
            return None;
        }

        // First call sizes the buffer; ERROR_MORE_DATA is the expected result.
        let mut kind: u32 = 0;
        let mut len: u32 = 0;
        let status = RegQueryValueExW(
            hkey,
            name.as_ptr() as PCWSTR,
            std::ptr::null(),
            &mut kind,
            std::ptr::null_mut(),
            &mut len,
        );
        if status != ERROR_SUCCESS && status != ERROR_MORE_DATA {
            RegCloseKey(hkey);
            return None;
        }
        if kind != REG_SZ && kind != REG_EXPAND_SZ {
            RegCloseKey(hkey);
            return None;
        }
        // Guard against a corrupt/huge value.
        if len == 0 || len > 4096 {
            RegCloseKey(hkey);
            return None;
        }

        let mut buf = vec![0u8; len as usize];
        let status = RegQueryValueExW(
            hkey,
            name.as_ptr() as PCWSTR,
            std::ptr::null(),
            &mut kind,
            buf.as_mut_ptr(),
            &mut len,
        );
        RegCloseKey(hkey);
        if status != ERROR_SUCCESS {
            return None;
        }
        buf.truncate(len as usize);
        // REG_SZ is UTF-16LE, usually NUL-terminated but the terminator is not
        // guaranteed to be counted in len — decode leniently and trim it.
        let units: Vec<u16> = buf
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let s = String::from_utf16_lossy(&units);
        let s = s.trim_matches('\0').trim().to_string();
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    }
}

/// The Windows system proxy for HTTPS traffic, if one is enabled.
///
/// `ProxyServer` has two shapes: a single `host:port` used for everything, or a
/// per-scheme list such as `http=...;https=...;ftp=...`. `ProxyOverride` lists
/// hosts that must bypass the proxy; `<local>` and bare hostnames are honoured
/// the same way the WinHTTP matcher does it.
/// Hosts the updater actually talks to. A release asset download starts at
/// `github.com` and follows a 302 to a `*.githubusercontent.com` CDN host, so
/// ProxyOverride entries matching either must be honoured.
const UPDATE_HOSTS: [&str; 5] = [
    "github.com",
    "codeload.github.com",
    "objects.githubusercontent.com",
    "github-releases.githubusercontent.com",
    "release-assets.githubusercontent.com",
];

/// Pick the proxy to use for HTTPS traffic out of a `ProxyServer` value.
///
/// Two shapes exist: a bare `host:port` used for all schemes, or a per-scheme
/// list like `http=1.2.3.4:80;https=1.2.3.5:443;ftp=...`. In the per-scheme
/// form https wins; http is the fallback.
fn pick_proxy_server(server: &str) -> Option<String> {
    let server = server.trim();
    if server.is_empty() {
        return None;
    }
    if !server.contains('=') {
        return Some(server.to_string());
    }
    let mut fallback: Option<String> = None;
    for part in server.split(';') {
        let mut kv = part.trim().splitn(2, '=');
        let key = kv.next().unwrap_or("").trim().to_ascii_lowercase();
        let val = kv.next().unwrap_or("").trim().to_string();
        if val.is_empty() {
            continue;
        }
        match key.as_str() {
            "https" => return Some(val),
            "http" => {
                if fallback.is_none() {
                    fallback = Some(val);
                }
            }
            _ => {}
        }
    }
    fallback
}

/// True when `ProxyOverride` says the updater's hosts should bypass the proxy.
///
/// Entries are `;`-separated and may carry a leading `*` wildcard (`*.example`)
/// or be `<local>`, which only means bare hostnames / IPs and never matches a
/// public host like github.com, so it is ignored here.
fn override_bypasses_update_hosts(overrides: &str) -> bool {
    for entry in overrides.split(';') {
        // Strip the wildcard AND any leading dot it leaves behind: "*.github.com"
        // must normalise to "github.com", not ".github.com", or neither the
        // equality test nor the ".<entry>" suffix test can ever match.
        let e = entry
            .trim()
            .trim_start_matches('*')
            .trim_start_matches('.')
            .trim()
            .to_ascii_lowercase();
        if e.is_empty() || e == "<local>" {
            continue;
        }
        for host in UPDATE_HOSTS {
            if host == e || host.ends_with(&format!(".{}", e)) {
                return true;
            }
        }
    }
    false
}

#[cfg(windows)]
fn windows_system_proxy() -> Option<String> {
    if reg_read_dword("ProxyEnable").unwrap_or(0) != 1 {
        return None;
    }
    let server = reg_read_string("ProxyServer")?;
    let candidate = pick_proxy_server(&server)?;
    if let Some(overrides) = reg_read_string("ProxyOverride") {
        if override_bypasses_update_hosts(&overrides) {
            eprintln!("[update] ProxyOverride excludes GitHub hosts; not using system proxy");
            return None;
        }
    }
    Some(candidate)
}

#[cfg(not(windows))]
fn windows_system_proxy() -> Option<String> {
    None
}

/// Normalise a bare `host:port` (the common registry form) into a URL that
/// `reqwest` accepts, then parse it.
fn parse_proxy_url(raw: &str) -> Option<url::Url> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    let with_scheme = if s.contains("://") {
        s.to_string()
    } else {
        format!("http://{}", s)
    };
    match url::Url::parse(&with_scheme) {
        Ok(u) if u.scheme() == "http" || u.scheme() == "https" || u.scheme() == "socks5" => Some(u),
        _ => None,
    }
}

/// True when a proxy is already configured via environment variables.
///
/// reqwest always honours these: its `Matcher::from_system()` starts from
/// `from_env()`, and only the registry-reading half of it is compiled out in
/// this build. So environment proxies need no help from us.
fn env_proxy_present() -> bool {
    ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]
        .iter()
        .any(|k| std::env::var(k).map(|v| !v.trim().is_empty()).unwrap_or(false))
}

/// The proxy the in-app updater should be told to use, if any.
///
/// This FILLS A GAP rather than replacing reqwest's behaviour: we only supply a
/// proxy when the environment has none, because reqwest already reads
/// `*_PROXY` variables. Calling `.proxy()` sets `auto_sys_proxy = false`
/// (reqwest client.rs:1408-1410), which would DISCARD that native env handling
/// along with reqwest's own NO_PROXY support — so we must not call it when the
/// environment is already configured.
fn update_proxy_override() -> Option<url::Url> {
    if env_proxy_present() {
        return None;
    }
    let sys = windows_system_proxy()?;
    match parse_proxy_url(&sys) {
        Some(u) => {
            eprintln!("[update] using Windows system proxy {}", u);
            Some(u)
        }
        None => {
            eprintln!("[update] ignoring unusable system proxy {:?}", sys);
            None
        }
    }
}

/// Build an updater that respects the system proxy.
///
/// Used by BOTH check_update and install_update: without the proxy, a user on a
/// system-proxy setup would not even see the update banner, because the check
/// itself would time out.
///
/// `timeout` needs to differ per phase, which is easy to get wrong: the plugin
/// passes it straight to `reqwest::ClientBuilder::timeout` inside `download()`
/// (updater.rs:663-682), and reqwest documents that as "a total request
/// timeout... applied from when the request starts connecting until the
/// response body has finished" (reqwest 0.13.3 async_impl/client.rs:1429-1435).
/// So a short timeout that is right for the tiny `latest.json` check would also
/// cut off a 25 MB installer download on a slow link, mid-stream, every time.
fn build_updater(app: &AppHandle, timeout: Duration) -> Result<tauri_plugin_updater::Updater, String> {
    let mut builder = app.updater_builder();
    if let Some(proxy) = update_proxy_override() {
        builder = builder.proxy(proxy);
    }
    builder = builder.timeout(timeout);
    builder.build().map_err(|e| e.to_string())
}

/// Timeout for the metadata check: it fetches a few hundred bytes of JSON, so
/// fail fast and let the frontend stay quiet.
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);
/// Timeout for download+verify+install. Generous on purpose -- this covers
/// streaming the whole installer. A dropped connection still errors out
/// promptly via the stream itself; this bound is only a backstop for a
/// connection that stalls without closing.
const INSTALL_TIMEOUT: Duration = Duration::from_secs(600);

#[tauri::command]
async fn check_update(app: AppHandle) -> Result<Option<String>, String> {
    let updater = build_updater(&app, CHECK_TIMEOUT)?;
    match updater.check().await {
        Ok(Some(update)) => Ok(Some(update.version.clone())),
        Ok(None) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Download, verify and install the pending update, then let NSIS restart us.
///
/// Emits `update-progress` with `{phase, received, total}` so the frontend can
/// drive a progress bar. `phase` is one of:
/// `downloading` / `verifying` / `installing`.
///
/// On success this never returns on Windows: `install_inner` calls
/// `std::process::exit(0)` (updater.rs:865) right after `ShellExecuteW` hands
/// off to the installer, which restarts the app via NSIS `/R`. On failure it
/// returns Err and the frontend MUST fall back to opening the release page —
/// see docs/UPDATE_STRATEGY.md section 5.
///
/// Split into `download()` + `install()` rather than the one-shot
/// `download_and_install()` for one reason: the one-shot call goes straight from
/// signature verification into `process::exit(0)`, so the UI would sit on
/// "verifying" and then vanish. Emitting `installing` between the two gives the
/// user an accurate last message before the window disappears.
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<String, String> {
    // One updater, one check, then a per-phase timeout override.
    //
    // The plugin applies `self.timeout` to BOTH the metadata request
    // (updater.rs:458-460) and the installer download (updater.rs:670-672),
    // and reqwest documents it as a total deadline that covers the streamed
    // body -- so no single value can serve both phases. A 30s timeout would
    // cut off a 25 MB download mid-stream on a slow link (every time, at the
    // same point, which is the worst kind of bug to diagnose); a 600s timeout
    // would make a dead connection hang for ten minutes before the frontend's
    // browser fallback could fire.
    //
    // `Update::timeout` is a *public* field and `download()` reads it off the
    // struct, so the download timeout can be raised after the check has
    // already succeeded. That avoids both problems without a second HTTP
    // request (`configure_client` cannot distinguish the two call sites).
    let updater = build_updater(&app, CHECK_TIMEOUT)?;
    let mut update = updater
        .check()
        .await
        .map_err(|e| format!("check failed: {}", e))?
        .ok_or_else(|| "no update available".to_string())?;
    update.timeout = Some(INSTALL_TIMEOUT);

    let version = update.version.clone();
    eprintln!("[update] installing {}", version);

    // Progress accounting. The chunk callback is FnMut + Send, so accumulate
    // behind a Mutex and throttle emission to ~10/s instead of flooding IPC on
    // a fast link.
    let received = std::sync::Arc::new(parking_lot::Mutex::new(0u64));
    let last_emit = std::sync::Arc::new(parking_lot::Mutex::new(std::time::Instant::now()));

    let app_chunk = app.clone();
    let received_chunk = received.clone();
    let last_emit_chunk = last_emit.clone();

    let bytes = update
        .download(
            move |chunk_len, content_length| {
                let mut got = received_chunk.lock();
                *got += chunk_len as u64;
                let total_bytes = *got;
                let mut last = last_emit_chunk.lock();
                if last.elapsed() >= Duration::from_millis(100) {
                    *last = std::time::Instant::now();
                    drop(last);
                    drop(got);
                    let _ = app_chunk.emit(
                        "update-progress",
                        serde_json::json!({
                            "phase": "downloading",
                            "received": total_bytes,
                            "total": content_length,
                        }),
                    );
                }
            },
            {
                // Fired after the last chunk, before verify_signature runs.
                let app_done = app.clone();
                move || {
                    let _ = app_done.emit(
                        "update-progress",
                        serde_json::json!({ "phase": "verifying", "received": 0, "total": 0 }),
                    );
                }
            },
        )
        .await
        .map_err(|e| format!("download failed: {}", e))?;

    // download() has already verified the minisign signature at this point
    // (updater.rs:712), so the bytes are authentic and install() cannot
    // introduce anything unverified.
    let app_install = app.clone();
    let _ = app_install.emit(
        "update-progress",
        serde_json::json!({ "phase": "installing", "received": 0, "total": 0 }),
    );
    // Give the webview a moment to actually paint that message. emit() only
    // queues onto the IPC channel; without this yield the process can exit
    // before the event is delivered and the user never sees it.
    tokio::time::sleep(Duration::from_millis(150)).await;

    update
        .install(bytes)
        .map_err(|e| format!("install failed: {}", e))?;

    // Reached only on a platform where install does not exit the process. On
    // Windows install_inner calls process::exit(0) after handing off to NSIS.
    Ok(version)
}


/// Load translated UI strings.
///
/// `async` + `spawn_blocking` for the same reason as `parse_share`: when the
/// caller passes `lang: "auto"`, `resolve_language` populates `AUTO_LANG` via
/// `detect_auto_language`, which shells out to `powershell (Get-UICulture).Name`.
/// That is a ~900ms blocking wait (PowerShell/.NET cold start), and a sync
/// command would spend it on the UI thread — freezing the window on first
/// launch. `OnceLock` means it happens only once per process, but once is
/// enough to be noticeable while the window is coming up.
#[tauri::command]
async fn get_lang_strings(lang: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = find_project_root().map_err(|e| e.to_string())?;
        let lang_path = root.join("lang.json");
        let raw = read_utf8_file(&lang_path)?;
        eprintln!("[get_lang_strings] read {} bytes", raw.len());
        if raw.trim().is_empty() {
            eprintln!("[get_lang_strings] file empty");
            return Err("lang.json is empty".to_string());
        }
        let json: Value = serde_json::from_str(&raw).map_err(|e| {
            eprintln!("[get_lang_strings] JSON parse error: {}", e);
            e.to_string()
        })?;
        let resolved = resolve_language(&lang);
        let strings = json.get(&resolved)
            .or_else(|| json.get("en-US"))
            .cloned()
            .ok_or_else(|| format!("language '{}' not found in lang.json", resolved))?;
        Ok(serde_json::json!({
            "lang": resolved,
            "strings": strings,
        }))
    })
    .await
    .map_err(|e| format!("lang task panicked: {}", e))?
}

// NOTE on orphaned aria2c processes: a Win32 Job Object with
// JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE would be the textbook fix for killing
// aria2c children when the GUI dies. It was implemented and then removed
// because the job handle interacted badly with the release profile
// (lto + opt-level="s") during WebView2 initialisation — the app exited
// immediately on launch. Normal close paths are covered by
// DownloadManager::cancel_all() on WindowEvent::Destroyed, and per-download
// cancel uses `taskkill /T /F` to take down the whole process tree.
// If you revisit this, reproduce the release-build exit first.

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Ensure embedded scripts are available on disk (single-exe mode).
    if let Err(e) = ensure_resources_extracted() {
        eprintln!("[warn] 无法释放内置资源到 APPDATA: {}", e);
    }

    // setup_job_object() temporarily disabled:
    // Win32 Job Object causes release build to exit immediately (conflict with
    // lto + opt-level="s" + WebView2 init). The existing WindowEvent::Destroyed
    // handler already cancels active downloads on normal close.

    let manager = DownloadManager::new();
    if MANAGER.set(manager.clone()).is_err() {
        eprintln!("[warn] download manager already initialized");
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            parse_share,
            start_download,
            cancel_download,
            get_default_output_dir,
            open_folder,
            get_config,
            save_config,
            get_lang_strings,
            get_version,
            check_update,
            install_update,
            paths_exist,
            minimize_window,
            maximize_window,
            hide_window,
            show_window,
            exit_app,
        ])
        .setup(move |app| {
            let app_handle = app.handle().clone();
            let main_window = app.get_webview_window("main")
                .ok_or_else(|| anyhow::anyhow!("主窗口未找到"))?;

            // --- Tray Icon: left-click shows window ---
            if let Some(tray) = app.tray_by_id("main-tray") {
                let win = main_window.clone();
                tray.on_tray_icon_event(move |_tray, event| {
                    if let tauri::tray::TrayIconEvent::Click { button: tauri::tray::MouseButton::Left, .. } = event {
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                });
            }

            // --- Close confirmation ---
            {
                let _win = main_window.clone();
                let ah = app_handle.clone();
                main_window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        // Always prevent default close; let frontend decide.
                        api.prevent_close();
                        let _ = ah.emit("show-exit-confirm", ());
                    }
                });
            }

            // --- Cancel active downloads on explicit exit ---
            {
                let m = manager.clone();
                main_window.on_window_event(move |event| {
                    if let tauri::WindowEvent::Destroyed = event {
                        m.cancel_all();
                    }
                });
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

// ==================== Window Control Commands ====================

#[tauri::command]
fn minimize_window(window: tauri::WebviewWindow) {
    let _ = window.minimize();
}

#[tauri::command]
fn maximize_window(window: tauri::WebviewWindow) {
    if let Ok(true) = window.is_maximized() {
        let _ = window.unmaximize();
    } else {
        let _ = window.maximize();
    }
}

#[tauri::command]
fn hide_window(window: tauri::WebviewWindow) {
    let _ = window.hide();
}

#[tauri::command]
fn show_window(window: tauri::WebviewWindow) {
    let _ = window.show();
    let _ = window.set_focus();
}

#[tauri::command]
fn exit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[cfg(test)]
mod tests {
    use super::*;

    // --- pick_proxy_server -------------------------------------------------

    #[test]
    fn bare_host_port_is_used_as_is() {
        assert_eq!(
            pick_proxy_server("127.0.0.1:7897").as_deref(),
            Some("127.0.0.1:7897")
        );
    }

    #[test]
    fn per_scheme_prefers_https_over_http() {
        assert_eq!(
            pick_proxy_server("http=10.0.0.1:80;https=10.0.0.2:443;ftp=10.0.0.3:21").as_deref(),
            Some("10.0.0.2:443")
        );
    }

    #[test]
    fn per_scheme_falls_back_to_http_when_no_https() {
        assert_eq!(
            pick_proxy_server("http=10.0.0.1:80;ftp=10.0.0.3:21").as_deref(),
            Some("10.0.0.1:80")
        );
    }

    #[test]
    fn per_scheme_ignores_empty_values_and_spaces() {
        assert_eq!(
            pick_proxy_server(" http = 10.0.0.1:80 ; https= ").as_deref(),
            Some("10.0.0.1:80")
        );
    }

    #[test]
    fn empty_server_yields_none() {
        assert_eq!(pick_proxy_server(""), None);
        assert_eq!(pick_proxy_server("   "), None);
    }

    // --- override_bypasses_update_hosts ------------------------------------

    #[test]
    fn override_with_local_entry_does_not_bypass_github() {
        // The real-world value seen on a Clash machine: <local> plus RFC1918
        // ranges. None of it may suppress the proxy for github.com.
        let real = "localhost;127.*;192.168.*;10.*;172.16.*;<local>";
        assert!(!override_bypasses_update_hosts(real));
    }

    #[test]
    fn override_naming_github_bypasses() {
        assert!(override_bypasses_update_hosts("github.com"));
        assert!(override_bypasses_update_hosts("*.github.com"));
    }

    #[test]
    fn override_naming_githubusercontent_bypasses() {
        assert!(override_bypasses_update_hosts("githubusercontent.com"));
        assert!(override_bypasses_update_hosts("*.githubusercontent.com"));
    }

    #[test]
    fn override_unrelated_host_does_not_bypass() {
        assert!(!override_bypasses_update_hosts("example.com;*.internal"));
    }

    #[test]
    fn override_prefix_lookalike_does_not_bypass() {
        // "notgithub.com" must not match "github.com" by prefix accident.
        assert!(!override_bypasses_update_hosts("notgithub.com"));
        assert!(!override_bypasses_update_hosts("evilexample.com"));
    }

    // --- parse_proxy_url ----------------------------------------------------

    #[test]
    fn bare_host_port_becomes_http_url() {
        let u = parse_proxy_url("127.0.0.1:7897").expect("should parse");
        assert_eq!(u.scheme(), "http");
        assert_eq!(u.host_str(), Some("127.0.0.1"));
        assert_eq!(u.port(), Some(7897));
    }

    #[test]
    fn full_urls_keep_their_scheme() {
        let u = parse_proxy_url("http://127.0.0.1:7890").expect("http");
        assert_eq!(u.scheme(), "http");
        let u = parse_proxy_url("socks5://127.0.0.1:1080").expect("socks5");
        assert_eq!(u.scheme(), "socks5");
    }

    #[test]
    fn junk_is_rejected() {
        assert!(parse_proxy_url("").is_none());
        assert!(parse_proxy_url("   ").is_none());
        assert!(parse_proxy_url("not a url at all").is_none());
        assert!(parse_proxy_url("file:///etc/passwd").is_none());
    }
}
