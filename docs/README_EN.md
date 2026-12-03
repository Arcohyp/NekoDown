# NekoDown

**A Cloudreve share link downloader optimised for the NekoGAL community**

[中文](../README.md) | English | [NekoGAL](https://www.nekogal.com/) | [Download](https://github.com/Arcohyp/NekoDown/releases) | [Issues](https://github.com/Arcohyp/NekoDown/issues)

NekoDown provides both a native GUI and a command-line interface for downloading Cloudreve share links. It auto-invokes aria2 for multi-threaded downloads, supports CJK filenames, resume interrupted downloads, disk-space checks, and automatic retries.

> 🐾 **Deeply optimised for [NekoGAL](https://www.nekogal.com/)** — fully supports its Cloudflare R2 storage backend, large-file downloads, and Chinese/Japanese filename handling.

---

## ✨ Features

- 🪟 **Native GUI** (Tauri + WebView2): dark / light dual-theme switching, single-file `.exe` ~5 MB
- 📦 **Single-file executable**: `nekodown-gui.exe` bundles all scripts and language packs; extracts automatically on first launch — no need to carry a `lib/` folder
- 🌿 **Portable-first**: extracts next to the executable (desktop, USB, etc.); falls back to `%LOCALAPPDATA%` if the directory is read-only
- ⌨️ **Command-line version** (PowerShell): pure `.ps1` scripts, zero dependencies
- 🚀 **Multi-threaded acceleration**: aria2 multi-connection downloads, 1–16 connections per file, with parallel multi-file downloads in the GUI
- 📦 **Auto-install aria2**: downloads to `tools/aria2/` automatically on first run — no manual setup
- 🌍 **Bilingual UI**: auto-detects system language; supports `zh-CN` / `en-US`
- 🔑 **Password-protected shares**: extraction codes in `/s/<id>/<code>` links are honoured; missing/wrong codes produce a clear prompt instead of a misleading "no files found"
- 🔁 **One-click in-app update**: check → download with a live progress bar → minisign signature verification → silent NSIS install → auto-restart; any failure falls back to opening the Releases page. Honours the Windows system proxy
- 🔄 **Resume interrupted downloads**: detects `.aria2` control files and resumes automatically
- 🛡️ **Safe filenames**: sanitises Windows reserved names and invalid characters (CON/PRN/…)
- 💾 **Disk-space check**: verifies available space before downloading

### 🎨 Theme Preview

Follows the official site's design language: a single `--tone-h` hue drives every neutral, with translucent glass panels over an ambient glow. First launch follows your OS light/dark preference; the palette button in the top-right switches manually and remembers your choice.

| Dark | Light |
|:---:|:---:|
| ![Dark theme](ui_theme_dark_en.png) | ![Light theme](ui_theme_light_en.png) |

---

## 📥 Download

Grab the latest release from [GitHub Releases](https://github.com/Arcohyp/NekoDown/releases):

| File | Purpose |
|------|---------|
| `NekoDown_x.y.z_x64-setup.exe` | **NSIS installer** (recommended) — creates Start Menu shortcuts and an uninstall entry |
| `nekodown-gui.exe` | **Single-file GUI** — drop it anywhere and double-click; required files auto-extract on first launch |
| `NekoDown_x.y.z_x64-portable.zip` | **Full portable package** — includes CLI tools (`neko-down.ps1` + `lib/`), no installation |

---

## 🚀 Quick Start

### GUI Users

1. Double-click `NekoDown_x.y.z_x64-setup.exe` to install, or just drop `nekodown-gui.exe` anywhere you like
2. Launch NekoDown, paste a Cloudreve share link into the top input box
3. Click **Parse**, wait for the file list to load, then click **Start Download**
4. Click the 🎨 button in the top-right to switch themes

> Even if you only copied the single `nekodown-gui.exe`, it will auto-extract the required `lib/` scripts and `lang.json` on first launch (preferably next to the executable, or falls back to `%LOCALAPPDATA%\NekoDown` if the directory is read-only).

Supported link formats:

```
https://pan.nekogal.top/s/xxxxx
https://pan.nekogal.top/s/xxxxx/yyyy    (share with an extraction code)
https://pan.nekogal.top/home?path=cloudreve%3A%2F%2Fxxxxx%40share
https://share.nekogal.top/home?path=cloudreve%3A%2F%2Fxxxxx%40share
https://pan.xxx.com/s/xxxxx        (any Cloudreve v4 instance)
```

### CLI Users

```powershell
# Interactive mode
.\neko-down.ps1

# Direct link
.\neko-down.ps1 -ShareLink "https://pan.nekogal.top/s/yE4u7"

# Custom directory & connections
.\neko-down.ps1 -ShareLink "..." -OutputDir "D:\Downloads" -Aria2Connections 16
```

Or double-click the `双击运行.cmd` launcher in the project root.

---

## ⚙️ Configuration

Edit `config.json` (shared by GUI and CLI):

```json
{
  "defaultOutputDir": "C:\\NekoDown\\downloads",
  "defaultConnections": 16,
  "maxParallelDownloads": 3,
  "autoRetry": true,
  "maxRetries": 3,
  "logEnabled": true,
  "checkDiskSpace": true,
  "minFreeSpaceGB": 2,
  "proxy": "",
  "language": "auto",
  "soundEnabled": true,
  "closeAction": "ask",
  "rememberCloseAction": false
}
```

| Field | Description | Default |
|-------|-------------|---------|
| `defaultOutputDir` | Default download directory | `<install dir>/downloads` |
| `defaultConnections` | aria2 connections per file (aria2 caps this at 16) | `16` |
| `maxParallelDownloads` | Files downloaded at the same time (GUI, caps at 16) | `3` |
| `autoRetry` | Retry automatically after a failure | `true` |
| `maxRetries` | Number of retry attempts | `3` |
| `logEnabled` | Write to `logs/` | `true` |
| `checkDiskSpace` | Verify free space before downloading | `true` |
| `minFreeSpaceGB` | Refuse to start when free space is below this | `2` |
| `proxy` | HTTP proxy | `""` |
| `language` | `auto` / `zh-CN` / `en-US` | `auto` |
| `soundEnabled` | Completion / failure sound effects | `true` |
| `closeAction` | On close: `ask` every time / `tray` minimise to tray / `exit` quit | `ask` |
| `rememberCloseAction` | Remember the close choice and skip the dialog next time | `false` |

The GUI settings panel mirrors this configuration in a graphical form.

---

## 🏗️ Architecture

```
NekoDown/
├── neko-down.ps1            CLI entry (thin 306-line wrapper, dot-sources lib/*)
├── config.json              Shared configuration
├── lang.json                Bilingual dictionary (194 keys)
├── lib/
│   ├── core.ps1             Download core (API, aria2, Start-FileDownload)
│   ├── i18n.ps1             Localisation (L function + lang.json loader)
│   ├── log.ps1              Logger class + console output helpers
│   └── tauri-bridge.ps1     JSON-lines bridge for Rust invocation
├── gui-tauri/               Tauri 2 GUI project
│   ├── src/                 Frontend (HTML + CSS + JS)
│   └── src-tauri/           Backend (Rust)
├── scripts/
│   ├── bump-version.ps1     One-shot version bump / release
│   └── verify-minisign.py   Zero-dependency offline signature verifier (selftest + artifact check)
├── docs/                    English README and update-strategy notes
└── 双击运行.cmd              CLI launcher
```

The GUI uses a Tauri architecture: the Rust backend handles the window shell, process orchestration, and resource extraction; the actual download logic is shared with the CLI via `lib/`. At compile time, `lib/*.ps1` and `lang.json` are embedded into the binary via `include_str!`, so the single `nekodown-gui.exe` can run standalone. On first launch, embedded resources are extracted to disk (portable-first, with a fallback to `%LOCALAPPDATA%`). The frontend communicates with Rust via `invoke()`, and progress events stream back to the UI through Tauri events.

---

## 🔧 Building from Source

### CLI

No build required — just run `.\neko-down.ps1`.

### GUI

Prerequisites:

- [Rust](https://rustup.rs/) (install via rustup)
- [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) (include "Desktop development with C++" workload)
- WebView2 runtime (included in Windows 10/11)

```powershell
cd gui-tauri
cargo install tauri-cli --locked
cargo tauri dev          # Development mode (hot reload)
cargo tauri build        # Build release .exe + NSIS installer
```

Build artifacts are in `gui-tauri/src-tauri/target/release/`:

- `nekodown-gui.exe` — portable executable
- `bundle/nsis/NekoDown_*_x64-setup.exe` — NSIS installer

> Without the signing key locally, build with `cargo tauri build -c '{"bundle":{"createUpdaterArtifacts":false}}'` to skip updater signing; the artifact installs and runs normally but must not be distributed as an auto-update package. See [RELEASING.md](../RELEASING.md) for the release flow.

---

## ❓ FAQ

### Double-clicking `.cmd` flashes and closes

In CLI mode: check the `logs/` directory. Usually this means aria2 auto-installation failed (internet required on first run). Manual install: `winget install aria2.aria2`.

### Download returns 403 Forbidden

NekoGAL's R2 storage occasionally rate-limits single IPs; the script already sets browser-level request headers. Try using a proxy or downloading at a different time.

### GUI is blank / unresponsive

Check if WebView2 is installed: `Get-AppxPackage Microsoft.WebView2`. Older Windows 10 builds may need a separate install: https://developer.microsoft.com/microsoft-edge/webview2/

### CJK filenames are garbled

`v3.0+` enforces UTF-8. If older Windows still shows garbled text, go to *Region Settings → Administrative → Change system locale* and check "Use Unicode UTF-8 for worldwide language support".

### It says "extraction code required" / "incorrect code"

The share is password-protected. Paste the full link `https://…/s/<id>/<code>` and the code is carried automatically; if you only paste `/s/<id>`, the CLI prompts for the code interactively and the GUI shows a clear message (instead of a misleading "no files found").

### Can I download from Cloudreve instances other than NekoGAL?

Yes. `Parse-ShareLink` auto-detects `https://pan.xxx.com/s/xxxxx` for any Cloudreve v4 instance.

---

## 📝 Changelog

See [GitHub Releases](https://github.com/Arcohyp/NekoDown/releases).

### v3.5.1 (2026-12-03)

- 🔑 **Password-protected share fix**: the extraction code in `/s/<id>/<code>` links was silently dropped, Cloudreve answered 40069, and the UI misreported it as "no files found". All three input forms (URL / percent-encoded URI / bare id+code) now parse the code and embed it in every subsequent API request; missing/wrong codes give a clear prompt, and the CLI asks for the code interactively
- 🔁 **One-click update returns**: check → download (live progress bar) → minisign verification → silent NSIS install → auto-restart, all inside the app; any failure falls back to opening the Releases page. The installer is verified in memory before it ever touches disk — empty signatures and tampered packages are rejected (fail-closed)
- 🌐 **System-proxy support for updates**: reads the Windows registry system proxy (works with Clash system-proxy mode); check and download use separate timeouts (30 s / 600 s) so a slow installer download is no longer killed by the metadata-check timeout
- 🧊 **UI freeze fix**: parsing a share link no longer blocks the window message loop; the UI stays responsive with long lists or slow networks
- 🧰 **Offline signature verifier**: new `scripts/verify-minisign.py` (zero dependencies, 25 selftests) verifies release artifact signatures and key pairing offline

### v3.5.0 (2026-11-30)

- 🎨 **New icon**: redrawn in NekoGAL's 2026 visual language — a squircle tile with a pink-gradient cat mark, replacing the previous near-copy of the official flat square icon. All 52 Tauri/Windows/Android/iOS icon files regenerated
- ✨ **UI reskin**: aligned with the official design system; a single `--tone-h` hue drives every neutral, with translucent glass panels over an ambient glow, layered shadows and specular rim highlights for noticeably more depth
- 🌗 **Themes renamed**: `neko`/`sakura` are now plain `dark`/`light`. First launch follows the OS preference; a manual switch is remembered (existing settings migrate automatically, nothing is lost)
- 🚦 **Bounded download concurrency**: new `maxParallelDownloads` (default 3). Previously every selected file started at once — a 50-file share forked 100 processes (powershell + aria2c), causing multi-GB RSS and cold-start thrash
- 🐛 **aria2 connection cap**: aria2 exits with an error above 16 connections per server; the value is now clamped to 1–16 (README and the settings panel were corrected to match)
- 🐛 **Size-mismatch fix**: dropped the `Accept-Encoding: gzip, deflate, br` header — aria2 does not decompress response bodies, so the header caused downloads to fail on a size mismatch
- 🛡️ **Filename sanitiser fix**: the full-width slashes `／＼` in `Sanitize-FileName` were parsed as GBK by Windows PowerShell 5.1 and became three hanzi, so full-width slashes were never filtered *and* valid Chinese filenames were mangled. Rewritten as `\uFF0F`/`\uFF3C` escapes, which are independent of file encoding
- 💾 **GUI disk-space check**: previously only the CLI checked free space; the GUI download path now does too and reports a clear error instead of failing silently
- 📈 **Instant speed readout**: was a whole-session average, badly wrong during ramp-up; now a sliding-window instantaneous value with exponential smoothing
- 🩹 **Stall-detection crash fix**: the stalled check referenced a `li` variable that does not exist in that scope (only `row` does), throwing a ReferenceError that aborted the whole scan
- 🖱️ **Interaction polish** (verified with a headless walk of 9 scenarios × both themes): the update banner is now in-flow instead of floating over the language/settings/theme buttons; the parse button has a fixed width so switching to "Parsing…" no longer reflows the row; modals get a focus trap (Tab cycling, focus-on-open, focus-restore-on-close, and the exit dialog defaults to the safe "minimize to tray"); overall progress now shows an ETA; per-row cancel/retry buttons and the file checkbox meet the 24px WCAG target-size floor
- 🧹 **Event leak fix**: finished download processes never called `Unregister-Event` / `Dispose()`, so long batch runs accumulated event subscriptions
- 🧹 **Dead code removed**: dropped `setup_job_object` (40 lines, disabled by an lto + opt-level=s conflict) plus the unused `reqwest` and `windows` dependencies

### v3.4.3 (2026-06-10)

- ⏱️ **aria2 timeout protection**: added `--timeout=60` and `--connect-timeout=30` so a hung network cannot stall a download forever
- ➕ **Append while downloading**: newly parsed links can be added to the running queue without waiting for it to finish
- 🔔 **Stall detection**: warns "possibly stalled" after 30 s without a progress update
- 🚪 **Exit hint**: the close dialog now notes that quitting terminates all in-flight downloads
- 🎨 **Theme fix**: button hover colours adapted for both light and dark so text stays readable
- 🐛 **Empty path fix**: builds a fallback when a Cloudreve file has no `path`, resolving the "parameter cannot be empty" error

### v3.4.2 (2026-06-07)

- 🔒 **Removed auto-install updater**: replaced automatic download/install with a link to GitHub Releases, eliminating the RCE risk of executing unsigned EXEs
- 🛡️ **Security hardening**: `Sanitize-FileName` gained a full-width-slash filter; Windows reserved-name checks now include `CLOCK$`/`COM0`/`LPT0`
  > Note: the full-width-slash filter added here did not actually work under Windows PowerShell 5.1 — the literal was misparsed as GBK. It was fixed in v3.5.0.

> Earlier versions: [GitHub Releases](https://github.com/Arcohyp/NekoDown/releases).

---

## ⚠️ Disclaimer

- Cloudreve temporary download links expire in about 1 hour; the script auto-refreshes them
- Some antivirus software may flag PowerShell scripts; please add an exclusion if needed
- Respect copyright — this tool is intended only for content you have permission to access

---

**Made with 🐾 for the [NekoGAL](https://www.nekogal.com/) community.**
