# NekoDown

**专为 NekoGAL 优化的 Cloudreve 分享链接下载工具**

[English](docs/README_EN.md) | 中文

提供原生 GUI 和命令行两种使用方式，自动调用 aria2 多线程下载，支持中日文文件名、断点续传、磁盘空间检查、自动重试。

> 🐾 **本工具针对 [NekoGAL](https://www.nekogal.com/) 深度优化**，完美支持其 Cloudflare R2 存储后端、大文件下载及中文/日文文件名处理。

---

## ✨ 特性

- 🪟 **原生 GUI**（Tauri + WebView2）：暗色/亮色双主题切换，单文件 .exe 仅约 5 MB
- 📦 **单文件运行**：`nekodown-gui.exe` 内置全部脚本与语言包，首次启动自动释放，无需携带 `lib/` 文件夹
- 🌿 **绿色优先**：释放位置跟随 exe 所在目录（桌面、U盘均可）；若目录只读则自动 fallback 到 `%LOCALAPPDATA%`
- ⌨️ **命令行版本**（PowerShell）：纯 ps1 脚本，绿色便携，零依赖
- 🚀 **多线程加速**：aria2 多连接下载，每文件 1-16 连接，GUI 可并行下载多个文件
- 📦 **自动安装 aria2**：首次运行自动下载到 `tools/aria2/`，无需手动配置
- 🌍 **中英双语**：默认按系统语言切换，可手动指定 `zh-CN` / `en-US`
- 🔑 **提取码分享**：支持带提取码的分享链接（`/s/<id>/<提取码>`），缺码/错码时明确提示，不再误报「未找到文件」
- 🔁 **一键更新**：应用内检查新版 → 下载进度条 → minisign 验签 → 静默安装自动重启；失败自动降级打开 Releases 页，支持 Windows 系统代理
- 🔄 **断点续传**：检测 `.aria2` 控制文件，中断后自动恢复
- 🛡️ **安全文件名**：自动替换 Windows 非法字符与保留名（CON/PRN…）
- 💾 **磁盘空间检查**：下载前自动验证可用空间

### 🎨 主题预览

跟随官网设计语言：`--tone-h` 单色相驱动，半透明玻璃面板 + 环境光晕背景。首次运行跟随系统深浅色偏好，也可点击右上角调色板手动切换（切换后会记住你的选择）。

| 深色 | 浅色 |
|:---:|:---:|
| ![深色主题](docs/ui_theme_dark_zh.png) | ![浅色主题](docs/ui_theme_light_zh.png) |

---

## 📥 下载

到 [GitHub Releases](https://github.com/Arcohyp/NekoDown/releases) 下载最新版：

| 文件 | 用途 |
|---|---|
| `NekoDown_x.y.z_x64-setup.exe` | **NSIS 安装器**（推荐），自动创建开始菜单快捷方式与卸载入口 |
| `nekodown-gui.exe` | **单文件 GUI**，下载到任意位置双击运行，首次启动自动释放所需文件 |
| `NekoDown_x.y.z_x64-portable.zip` | **完整便携包**，含 CLI 工具（`neko-down.ps1` + `lib/`），绿色免安装 |

---

## 🚀 快速开始

### GUI 用户

1. 双击 `NekoDown_x.y.z_x64-setup.exe` 安装，或直接把 `nekodown-gui.exe` 放到任意目录
2. 启动 NekoDown，把 Cloudreve 分享链接粘贴到顶部输入框
3. 点 **Parse**，文件列表加载完后点 **开始下载**
4. 右上角 🎨 按钮切换主题

> 即使只复制了单个 `nekodown-gui.exe`，首次启动也会自动释放所需的 `lib/` 脚本和 `lang.json`（优先放在 exe 旁边，若不可写则放到 `%LOCALAPPDATA%\NekoDown`）。

支持的链接格式：

```
https://pan.nekogal.top/s/xxxxx
https://pan.nekogal.top/s/xxxxx/yyyy    (带提取码的分享)
https://pan.nekogal.top/home?path=cloudreve%3A%2F%2Fxxxxx%40share
https://share.nekogal.top/home?path=cloudreve%3A%2F%2Fxxxxx%40share
https://pan.xxx.com/s/xxxxx        (任何 Cloudreve v4 实例)
```

### 命令行用户

```powershell
# 交互模式
.\neko-down.ps1

# 直接传链接
.\neko-down.ps1 -ShareLink "https://pan.nekogal.top/s/yE4u7"

# 指定目录和线程数
.\neko-down.ps1 -ShareLink "..." -OutputDir "D:\Downloads" -Aria2Connections 16
```

或双击根目录的 `双击运行.cmd`。

---

## ⚙️ 配置

编辑 `config.json`（GUI 与 CLI 共用）：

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

| 字段 | 说明 | 默认 |
|---|---|---|
| `defaultOutputDir` | 默认下载目录 | `<安装目录>/downloads` |
| `defaultConnections` | aria2 每文件连接数（aria2 上限 16） | `16` |
| `maxParallelDownloads` | 同时下载的文件数（GUI，上限 16） | `3` |
| `autoRetry` | 失败后是否自动重试 | `true` |
| `maxRetries` | 失败重试次数 | `3` |
| `logEnabled` | 是否写 `logs/` | `true` |
| `checkDiskSpace` | 下载前检查可用空间 | `true` |
| `minFreeSpaceGB` | 空间低于此值则拒绝下载 | `2` |
| `proxy` | HTTP 代理 | `""` |
| `language` | `auto` / `zh-CN` / `en-US` | `auto` |
| `soundEnabled` | 完成/失败音效 | `true` |
| `closeAction` | 点关闭按钮时：`ask` 每次询问 / `tray` 最小化到托盘 / `exit` 直接退出 | `ask` |
| `rememberCloseAction` | 记住关闭选择，下次不再弹窗 | `false` |

GUI 内的设置面板会以图形化形式同步这份配置。

---

## 🏗️ 架构

```
NekoDown/
├── neko-down.ps1            CLI 入口（306 行薄壳，dot-source lib/*）
├── config.json              共享配置
├── lang.json                中英双语字典（194 keys）
├── lib/
│   ├── core.ps1             下载核心（API、aria2、Start-FileDownload）
│   ├── i18n.ps1             本地化（L 函数 + lang.json 加载）
│   ├── log.ps1              Logger 类 + 控制台输出助手
│   └── tauri-bridge.ps1     供 Rust 调用的 JSON-lines 桥接
├── gui-tauri/               Tauri 2 GUI 项目
│   ├── src/                 前端 (HTML + CSS + JS)
│   └── src-tauri/           后端 (Rust)
├── scripts/
│   ├── bump-version.ps1     一键改版本号 / 发版
│   └── verify-minisign.py   零依赖离线验签（自检 + 产物验签）
├── docs/                    英文 README 与更新策略文档
└── 双击运行.cmd              CLI 启动器
```

GUI 采用 Tauri 架构：Rust 后端负责 GUI 壳子、进程编排和资源分发；下载实际由 PowerShell 端复用 `lib/` 完成。Rust 侧在编译时将 `lib/*.ps1` 与 `lang.json` 通过 `include_str!` 嵌入二进制，首次启动自动释放到磁盘（绿色优先，目录不可写时 fallback 到 `%LOCALAPPDATA%`）。前端通过 `invoke()` 调 Rust 命令，进度通过 Tauri event 实时回流到 ProgressBar。

---

## 🔧 从源码构建

### CLI

无需构建，直接运行 `.\neko-down.ps1`。

### GUI

需要：

- [Rust](https://rustup.rs/)（rustup 一键装）
- [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)（含"使用 C++ 的桌面开发"工作负载）
- WebView2 运行时（Win10/11 自带）

```powershell
cd gui-tauri
cargo install tauri-cli --locked
cargo tauri dev          # 开发模式（热重载）
cargo tauri build        # 出 release .exe + NSIS 安装器
```

构建产物在 `gui-tauri/src-tauri/target/release/`：

- `nekodown-gui.exe` — 便携可执行
- `bundle/nsis/NekoDown_*_x64-setup.exe` — NSIS 安装器

> 本地构建若没有签名私钥，用 `cargo tauri build -c '{"bundle":{"createUpdaterArtifacts":false}}'` 跳过更新签名；产物可正常安装使用，但不能作为自动更新包分发。发版流程见 [RELEASING.md](RELEASING.md)。

---

## ❓ 常见问题

### 双击 .cmd 后窗口闪退

CLI 模式下：检查 `logs/` 里的日志，通常是 aria2 自动安装失败（首次运行需要联网）。手动安装：`winget install aria2.aria2`。

### 下载提示 403 Forbidden

NekoGAL 的 R2 存储有时对单一 IP 限速；脚本已配置浏览器级请求头。建议挂代理或换时段。

### GUI 没反应 / 白屏

检查 WebView2 是否安装：`Get-AppxPackage Microsoft.WebView2`。Win10 较老版本可能需要单独装一下：https://developer.microsoft.com/microsoft-edge/webview2/

### 中日文文件名乱码

`v3.0+` 强制 UTF-8。如果旧 Windows 还是乱码，去"区域设置 → 管理 → 更改系统区域设置"勾选"使用 Unicode UTF-8 提供全球语言支持"。

### 提示「需要提取码」/ 提取码错误

分享设置了提取码。直接粘贴完整链接 `https://…/s/<id>/<提取码>` 即可自动携带；只粘贴了 `/s/<id>` 时，CLI 会交互式询问提取码，GUI 会给出明确提示（而不是误报「未找到文件」）。

### 想下载 NekoGAL 之外的 Cloudreve 网盘？

支持。Parse-ShareLink 自动识别 `https://pan.xxx.com/s/xxxxx` 任何 Cloudreve v4 实例。

---

# 📝 更新日志

详见 [GitHub Releases](https://github.com/Arcohyp/NekoDown/releases)。

### v3.5.1 (2026-12-03)

- 🔑 **提取码分享修复**：`/s/<id>/<提取码>` 链接此前提取码被静默丢弃，Cloudreve 返回 40069 后被误报成「未找到文件」。现在三种输入形态（URL / 编码 URI / 裸 ID+码）都正确解析提取码并编入后续每个 API 请求；缺码/错码给出明确提示，CLI 支持交互式补码
- 🔁 **一键更新回归**：应用内完成检查 → 下载（实时进度条）→ minisign 验签 → NSIS 静默安装 → 自动重启，全程不离开应用；任何失败自动降级打开 Releases 页。验签通过后才落盘执行，空签名/篡改包一律拒绝（fail-closed）
- 🌐 **更新支持系统代理**：读取 Windows 注册表系统代理（Clash 系统代理模式可用），检查/下载分阶段超时（30s / 600s），慢网下载不再被检查超时误杀
- 🧊 **UI 冻结修复**：解析分享链接不再阻塞窗口消息循环，长列表/慢网络下界面保持响应
- 🧰 **离线验签脚本**：新增 `scripts/verify-minisign.py`（零依赖，25 项自检），可离线验证 release 产物签名与密钥配对

### v3.5.0 (2026-11-30)

- 🎨 **全新图标**：跟随 NekoGAL 2026 视觉语言重绘——圆角方形（squircle）底板 + 粉色渐变猫脸，替代原先近乎复刻官网的纯色方形图标，全套 52 个 Tauri/Windows/Android/iOS 图标重新生成
- ✨ **界面换肤**：对齐官网设计系统，`--tone-h` 单色相驱动全部中性色；半透明玻璃面板 + 环境光晕背景 + 分层阴影与高光边缘，观感更通透、更有层次
- 🌗 **主题重命名**：`neko`/`sakura` 改为直观的 `dark`/`light`，首次运行跟随系统深浅色偏好，手动切换后会记住选择（旧设置自动迁移，不会丢失）
- 🚦 **下载并发上限**：新增 `maxParallelDownloads`（默认 3）。此前一次性对全部分选文件发起下载，50 个文件会同时 fork 100 个进程（powershell + aria2c），导致内存暴涨与冷启动卡顿
- 🐛 **aria2 连接数修复**：超过 16 连接时 aria2 直接报错退出，现已收敛到 1–16（README 与设置面板上限同步修正）
- 🐛 **下载体积不匹配修复**：移除 `Accept-Encoding: gzip, deflate, br` 请求头——aria2 不解压响应体，该头会导致 size mismatch 失败
- 🛡️ **文件名过滤修复**：`Sanitize-FileName` 中的全角斜杠 `／＼` 被 Windows PowerShell 5.1 按 GBK 解析成三个汉字，导致全角斜杠从未被过滤、反而误伤正常中文文件名；改用 `\uFF0F`/`\uFF3C` 转义，与文件编码无关
- 💾 **GUI 磁盘空间检查**：此前仅命令行版本检查可用空间，GUI 下载路径现已补齐，空间不足时给出明确提示而非静默失败
- 📈 **速度显示改为瞬时值**：原为全会话平均速度，起步阶段严重失真；改为滑动窗口瞬时值 + 指数平滑
- 🩹 **卡住检测崩溃修复**：stalled 检测引用了不存在的 `li` 变量（实际作用域只有 `row`），导致 ReferenceError 中断整轮扫描
- 🖱️ **交互细节打磨**（headless 实测 9 场景 × 双主题后修复）：更新横幅改为嵌入布局，不再盖住语言/设置/主题按钮；解析按钮固定宽度，切换"解析中…"不再引起整行抖动；弹窗增加焦点陷阱（Tab 循环锁定、打开即聚焦、关闭归还焦点，退出弹窗默认聚焦安全的"最小化到托盘"）；总进度新增预计剩余时间（ETA）；行内取消/重试按钮与文件复选框命中区提升到 24px WCAG 标准
- 🧹 **资源泄漏修复**：下载进程结束未 `Unregister-Event` / `Dispose()`，长时间批量下载会累积事件订阅
- 🧹 **移除死代码**：删除被 lto+opt-level=s 冲突而禁用的 `setup_job_object`（40 行）及零使用的 `reqwest`、`windows` 依赖

### v3.4.3 (2026-06-10)

- ⏱️ **aria2 超时保护**：添加 `--timeout=60`、`--connect-timeout=30`，防止网络挂起导致下载无限卡住
- ➕ **下载中追加任务**：解析新链接后可直接追加到当前下载队列，无需等待全部完成
- 🔔 **卡住检测**：30 秒无进度更新自动提示"疑似卡住"
- 🚪 **关闭提示**：退出弹窗增加小字提示"退出将终止所有正在进行的下载"
- 🎨 **主题修复**：深浅色主题下按钮悬停颜色适配，文字始终清晰可读
- 🐛 **空 path 修复**：Cloudreve API 返回的文件缺少 path 时自动构建 fallback，解决"参数不能为空"错误

### v3.4.2 (2026-06-07)

- 🔒 **移除自动更新**：关闭自动下载安装功能，改为提示用户前往 GitHub Releases 手动下载，消除未签名 EXE 执行的 RCE 风险
- 🛡️ **安全加固**：`Sanitize-FileName` 增加 Unicode 全角斜杠过滤，Windows 保留名检查补全 `CLOCK$`/`COM0`/`LPT0`
  > 说明：此处新增的全角斜杠过滤在 Windows PowerShell 5.1 下实际未生效（字面量被按 GBK 误解析），已在 v3.5.0 修复。

### v3.4.1 (2026-05-17)

- 🐛 **修复自动更新崩溃**：重写 install_update，绕过签名验证崩溃
- 🔧 **引入签名密钥**：NSIS 安装器添加签名，支持 /UPDATE 静默更新
- 🎨 **分享信息显示修复**：长文件名溢出省略、grid 布局优化

### v3.4.0 (2026-05-17)

- 🎉 **重复文件检测**：下载前自动检查输出路径，已有文件跳过
- 🧹 **清除链接按钮**：Parse 旁新增 ✕ 按钮一键清空输入框
- 🔒 **自动粘贴收紧**：限定 /s/ 后 4-8 位字母数字
- 📦 **一键发版脚本**：新增 `scripts/bump-version.ps1`

> 更早版本详见 [GitHub Releases](https://github.com/Arcohyp/NekoDown/releases)。

---

## ⚠️ 注意

- Cloudreve 临时下载链接约 1 小时有效，脚本自动刷新
- 部分杀毒软件可能误报 PowerShell 脚本，请添加信任
- 版权归原作者，本工具仅供下载自己有权访问的内容

---

**Made with 🐾 for the [NekoGAL](https://www.nekogal.com/) community.**
