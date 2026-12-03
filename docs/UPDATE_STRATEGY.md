# NekoDown 更新策略与「一键更新」设计

本文固化对更新链路的源码级调研结论，供将来实施时直接使用，避免重复考古。
发版流程见 [RELEASING.md](../RELEASING.md)。

---

## 1. 当前状态：只有「提示 + 跳浏览器」

v3.4.2 起，应用内**不存在**任何下载或执行远端内容的代码路径。横幅按钮只是打开浏览器：

```js
// gui-tauri/src/main.js
$("update-now-btn").onclick = () => {
  opener.openUrl("https://github.com/Arcohyp/NekoDown/releases/latest");
};
```

按钮文案即 `update_now = "去 GitHub 下载"`（zh-CN）/ `"Download from GitHub"`（en-US）。
Rust 侧只有 `check_update`（`lib.rs:618-625`），返回版本号，不下载、不安装。

### 历史：一键更新曾存在，被主动删除

| tag | 日期 | zh-CN `update_now` | `install_update` 命令 |
|---|---|---|---|
| v3.3.3 | 2026-05-15 | 立即更新 | 有 |
| v3.3.4 | 2026-05-16 | 立即更新 | 有 |
| v3.4.0 | 2026-05-17 | 立即更新 | 有 |
| v3.4.1 | 2026-05-17 | 立即更新 | 有 |
| **v3.4.2** | **2026-06-07** | 去 GitHub 下载 | **无** |
| v3.4.3 | 2026-10-18 | 去 GitHub 下载 | 无 |
| v3.5.0 | 2026-12-01 | 去 GitHub 下载 | 无 |

- `aeefcac` feat: auto-update via GitHub Releases —— 引入
- `c2944c9` security: remove auto-install updater, replace with GitHub link —— 移除，理由为 RCE 风险

> **判据**：横幅按钮写「立即更新」的版本必然 ≤ v3.4.1。v3.4.3 已无此功能。

### 旧实现为何是 P0 隐患

`v3.4.1` 的 `lib.rs:559-641` 手写下载，注释自称「bypassing the plugin's broken verify_signature」：

```rust
let response = client.get(download_url).send().await?;   // 裸 reqwest
std::fs::write(&installer_path, &bytes)?;                // 写进可预测的 %TEMP% 路径
Command::new(&installer_path).args(["/S","/UPDATE"]).status()?;  // 未验签直接执行
Command::new(exe).spawn();  std::process::exit(0);       // 手工造「装完重启」的轮子
```

当时的 `CODE_REVIEW.md`（随 `c2944c9` 引入，现已删除）列为 **P0 / 🔴 高风险**，评审原话：
「如果只做一件事：先把自动更新的签名验证补上，这是唯一可能导致用户机器被完全控制的风险点。」

**注意**：那条注释的根源是 pubkey 配置演化 —— v3.3.3 为 `null`、v3.3.4/v3.4.0 为空字符串、
**v3.4.1 才填入真实 pubkey**。即 v3.4.1 起插件验签已可用，但手写路径仍保留，隐患白延续。

---

## 2. 插件原生路径：`download_and_install`

`tauri-plugin-updater` **2.10.1**（Cargo.lock 锁定）自带 `Update::download_and_install`
（`updater.rs:723`），等价于 `download()` + `install()`。

### 六步流程与旧实现的分水岭

| 步骤 | 旧实现（≤ v3.4.1） | 插件原生 2.10.1 |
|---|---|---|
| 下载 | 裸 `reqwest.get()` | `reqwest` 流式读入内存 `Vec<u8>`（`updater.rs:702-709`），每块回调进度 |
| **验签** | **完全没有** | `verify_signature(&buffer, &self.signature, &self.config.pubkey)?`（`updater.rs:712`），**落盘前在内存中验**，失败即中断 |
| 落盘 | `fs::write` 到可预测 `%TEMP%` 路径，可被占位 | `tempfile::Builder::tempdir().keep()` 随机名目录，独占创建 |
| 执行 | `Command::new(installer)` | `ShellExecuteW`（`updater.rs:854-863`） |
| 参数 | `["/S","/UPDATE"]` | `nsis_args()` 默认 `Passive` → `["/P","/R"]`，再拼 `/UPDATE /ARGS <原参数>`（`config.rs:36-45`、`updater.rs:801-817`） |
| 重启 | 手工 `spawn(exe)` + `exit(0)` | **NSIS 的 `/R` 原生完成**，随后 `std::process::exit(0)`（`updater.rs:865`） |

### 由此得出的两条结论

1. **不需要 `tauri-plugin-process`**，也不需要前端调 `relaunch()`。重启由 NSIS `/R` 负责。
   （Cargo.toml 中 `plugin-process` 计数为 0，历史上也从未出现过。）
2. **`restart_after_install` 在 2.10.1 中不存在**。那是 dev 分支 API，网上资料常误引。

### 验签是真实有效的：签名链已核对

| 检查项 | 值 |
|---|---|
| `tauri.conf.json` pubkey 的 key id | `73c666b607253e49` |
| v3.5.0 `latest.json` signature 的 key id | `73c666b607253e49` |
| 算法 | Ed25519 |

> pubkey 的 untrusted comment 写 `493E2507B666C673`，与 blob 内 `73c666b607253e49`
> **并不矛盾** —— 后者是前者的字节反序（minisign 以小端存 key id）。勿据此判断密钥不匹配。

### TLS 根证书来自系统证书库（安全性加分）

updater 默认 feature 为 `rustls-tls = ["reqwest/rustls-no-provider", "dep:rustls"]`，
而 `reqwest` 的 `rustls-no-provider = ["dep:rustls-platform-verifier", "__rustls"]`。

实测编译产物：`rustls_platform_verifier` **3 个**、`webpki_roots` **0 个**
→ 使用 **Windows 系统证书库**，而非硬编码 Mozilla 根证书。

---

## 3. 关键陷阱：`system-proxy` 未启用，会无视 Windows 系统代理

**这是本轮调研最重要的发现，也是最容易被忽略的坑。**

### 证据链

```
tauri-plugin-updater-2.10.1/Cargo.toml:96-102
    [dependencies.reqwest]
    version = "0.13"
    features = ["json", "stream"]
    default-features = false            ← 关掉了 reqwest 的默认 feature

reqwest-0.13.3/Cargo.toml:113-118
    default = ["default-tls", "charset", "http2", "system-proxy"]
reqwest-0.13.3/Cargo.toml:185
    system-proxy = ["hyper-util/client-proxy-system"]

hyper-util-0.1.20/Cargo.toml:75-78
    client-proxy-system = ["dep:system-configuration", "dep:windows-registry"]
hyper-util-0.1.20/src/client/proxy/matcher.rs:245-246
    #[cfg(all(feature = "client-proxy-system", windows))]
    win::with_system(&mut builder);     ← 读注册表 Internet Settings 的函数
```

旁证（三重）：
- `Cargo.lock` 中**无 `windows-registry`**（只有 `signal-hook-registry`）
- `target/release/deps/` 中 `windows_registry` 产物 **0 个**
- 无任何 `.d` 依赖文件引用 `windows-registry`

### 后果

`Matcher::from_system()`（`matcher.rs:238-249`）退化为只调 `from_env()`，
即**仅读取 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY` 环境变量**，
完全无视 Windows「Internet 选项」里的系统代理设置。

| 用户上网方式 | 浏览器手动下载 | 应用内 `download_and_install` |
|---|---|---|
| 直连 | ✅ | ✅ |
| Steam++ / FastGithub（**hosts 劫持**） | ✅ | ✅ 作用于 DNS 层，reqwest 同样吃到 |
| Clash **TUN 模式**（虚拟网卡） | ✅ | ✅ 作用于 IP 层 |
| Clash **系统代理模式**（改注册表） | ✅ | ❌ **静默失败** |
| 设了 `HTTPS_PROXY` 环境变量 | ✅ | ✅ |

### 为什么这个坑特别讨厌

失败形态是**超时**，不是立刻报错。用户点了「立即更新」，进度条转半天没动静。
而且他**不会想到是代理模式的锅**，只会认为「这软件的更新功能坏了」。

更矛盾的是：**能否打开 GitHub 网页，与应用内能否下载，走的是两条不同的路**。
一个人用 Clash 系统代理模式刷 GitHub 毫无障碍，却会在应用内更新上一直失败。

### 修正一个常见误解

「reqwest 直连，所以用不上加速器」——**错**。hosts 劫持作用于 DNS 解析层，
reqwest 解析 `github.com` 同样得到 `127.0.0.1`，所以 hosts 型加速器**能**走通。
真正的盲区只限「显式 HTTP 系统代理」这一种。

---

## 4. 为什么必须走 Rust 自定义 command

代理**能**补，但只有 Rust 侧能补：

| 能力 | 是否可用 | 位置 |
|---|---|---|
| `UpdaterBuilder::proxy(Url)` | ✅ 公开 | `updater.rs:242` |
| `UpdaterBuilder::no_proxy()` | ✅ 公开 | `updater.rs:248` |
| `Update.proxy` / `Update.no_proxy` | ✅ pub 字段 | `updater.rs:628-630` |
| JS 命令 `plugin:updater\|download_and_install` 接受 proxy 参数 | ❌ **不接受** | `commands.rs:155-162` 仅 `rid / on_event / headers / timeout` |
| `tauri.conf.json` 配 proxy | ❌ **无此字段** | `config.rs:91-104` |

**结论**：要让自动更新尊重系统代理，必须自己写一个 Rust command，
在 `updater_builder()` 上调 `.proxy(...)`。不能直接用官方 JS API。

### capability 门控（顺带澄清）

`permissions/default.toml` 的 `default` 集含 `allow-check / allow-download / allow-install / allow-download-and-install`，
而当前 `capabilities/default.json` **没有任何 `updater:*` 权限**。

- 走 **JS 官方 API** → **必须**加 `updater:default`
- 走 **Rust 自定义 command**（`app.updater_builder()`）→ **不需要**改 capability
  （现状 `check_update` 已证明可工作，v3.4.3 会弹横幅即为证）

### 前端是零构建的

`gui-tauri/package.json` **不存在**，`withGlobalTauri: true`，
`main.js` 用 `window.__TAURI__.core.invoke`。
插件虽自带 `api-iife.js`，但沿用「Rust command + invoke」与现有代码风格一致，
且这是唯一能注入代理的路径。

---

## 5. 实施方案

### 代理来源优先级

1. 用户在设置里手填的代理（若将来加此选项）
2. `HTTPS_PROXY` / `HTTP_PROXY` 环境变量
3. **Windows 注册表** `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`
   的 `ProxyEnable`（须为 1）与 `ProxyServer`
4. 以上皆无 → 不设代理，走直连

第 3 项是补 `system-proxy` 盲区的关键。

### 依赖已验证可离线添加

`Cargo.toml` 中加入（**已验证 `cargo check --offline` 通过**）：

```toml
[target.'cfg(windows)'.dependencies.windows-sys]
version = "0.59"
features = ["Win32_Foundation", "Win32_System_Registry"]
```

选 `0.59` 而非 `0.61` 的理由：**0.59.0 本来就在依赖树中**（Cargo.lock 已有），
不引入新版本、不增加二进制体积、离线缓存齐备。
feature 链为 `Win32_System_Registry → Win32_System → Win32 → Win32_Foundation`。

> ⚠️ 本地 `crates.io` 被运营商阻断，但 `~/.cargo/registry/index/` 索引缓存与
> `windows-sys-0.59.0.crate` 均在，故**离线可加此依赖**。实测 `cargo check --offline` 1m09s 通过。

### 文件级改动清单

| 文件 | 改动 |
|---|---|
| `gui-tauri/src-tauri/Cargo.toml` | 加 `windows-sys`（Windows-only，registry feature）、`url = "2"`、`tokio`（`time` feature，仅为 `sleep` 让出 IPC，见 5.3） |
| `gui-tauri/src-tauri/src/lib.rs` | 新增 `build_updater(app, timeout)` + `install_update` command：`updater_builder()` → 可选 `.proxy()` → `check()` → **`download()` + `install()` 两步**（非 `download_and_install`，见 5.2）；`download` 的 `on_chunk` 中节流 emit 进度事件。注册进 `generate_handler!` |
| `gui-tauri/src/main.js` | 横幅按钮改调 `install_update`；`listen("update-progress")` 驱动进度条（含无 Content-Length 的扫描动画降级）；**catch 到任何错误自动降级** `opener.openUrl(releases/latest)` 并在 4s 后恢复横幅 |
| `gui-tauri/src/index.html` | 横幅内新增进度条 DOM（复用 v3.4.1 残留的 `.update-progress-*` 样式，无需新 CSS 类） |
| `gui-tauri/src/styles.css` | 新增 `indeterminate` 扫描动画；进度条 `transition` 由 `.3s` 收紧到 `80ms`（见 5.1） |
| `lang.json` | `update_now` 改回「立即更新」/「Update now」；新增 `update_checking / downloading / downloading_pct / verifying / installing / failed_fallback`（中英双语）；删除无人引用的旧键 `updating` |

**零 capability 改动**（见第 4 节）。`updater` 插件权限不属于 capability 体系，
自定义 command 走 `core:default` 即可调用。

### 5.1 进度条动画时长必须短于事件间隔

后端把 chunk 事件节流到 **~100ms/次**（`lib.rs` 中 `last.elapsed() >= 100ms`）。
若 CSS `transition: width` 长于这个间隔，过渡永远追不上下一个目标值，
进度条会**全程滞后**，直到下载结束才突然跳到 100%。

原样式是 `.3s var(--ease)`（300ms > 100ms），已改为 `80ms linear`：
既保留平滑感，又落在事件节奏之内。

> 这个 bug 在 DOM 断言里**完全看不出来**——`fill.style.width` 一直是正确的
> `"62%"`，只有渲染出来的宽度是错的。是走查的几何断言（`getBoundingClientRect`
> 量到 51px / 632px ≈ 8%）把它逼出来的。

### 5.2 必须拆成 `download()` + `install()`，不能用 `download_and_install()`

`download_and_install()`（`updater.rs:723`）是 `download()` 紧跟 `install()` 的
一行组合。问题在于 Windows 的 `install_inner()` 在 `ShellExecuteW` 之后**立即**
`std::process::exit(0)`（`updater.rs:865`）——中间没有任何可以让 UI 说话的时机。

后果：用户会看到横幅停在「正在校验签名…」，然后窗口**凭空消失**。
「安装中，应用将自动重启」这条最该出现的提示，用一行式 API 永远不可能显示。

因此实现拆成两步，在中间补上 `installing` 事件：

```rust
let bytes = update.download(on_chunk, on_finish).await?;  // 末尾已 verify_signature
app.emit("update-progress", json!({"phase":"installing"}))?;
tokio::time::sleep(Duration::from_millis(150)).await;     // 让 IPC 真的送出去
update.install(bytes)?;                                   // → process::exit(0)
```

那句 `sleep` 不是凑数：`emit()` 只是把事件**入队**到 IPC 通道，
不 yield 的话进程可能在事件送达前就退出了，用户依旧看不到提示。

> 安全性不受影响：`download()` 返回前已执行 `verify_signature(&buffer, ...)`
> （`updater.rs:712`），`install()` 拿到的就是已验签的字节，中间不存在
> 可被替换的窗口。

### 5.3 timeout 必须分阶段，单一值会同时埋两个坑

插件把 `self.timeout` 同时用在**两处** HTTP 请求上：

| 用途 | 位置 | 请求体量 |
|---|---|---|
| `check()` 拉 `latest.json` | `updater.rs:458-460` | 几百字节 |
| `download()` 拉安装包 | `updater.rs:670-672` | ~25 MB，流式 |

而 reqwest 的 `ClientBuilder::timeout` 文档写明是
「**total request timeout** … from when the request starts connecting
**until the response body has finished**」（reqwest 0.13.3
`async_impl/client.rs:1429-1435`）——它管的是整个响应，**包含 body 流式读取**。

于是单一取值两头不讨好：

- **设 30s**（原本的实现）：慢网络下载 25MB 会在 30s 被硬切断，**每次必失败**，
  而且失败点固定在下载中途，最难排查。
- **设 600s**：`check()` 也继承它。网络刚断时，用户要盯着转圈**等满 10 分钟**
  才触发浏览器降级。

`configure_client` 钩子无法区分这两处调用（两条路径都会应用它），
但 **`Update::timeout` 是公开字段**（`pub timeout: Option<Duration>`），
而 `download()` 读的正是 `self.timeout`。所以只需在 `check()` 成功后覆写它：

```rust
const CHECK_TIMEOUT:   Duration = Duration::from_secs(30);   // 轻量 JSON，快速失败
const INSTALL_TIMEOUT: Duration = Duration::from_secs(600);  // 覆盖整个安装包流

let updater = build_updater(&app, CHECK_TIMEOUT)?;
let mut update = updater.check().await?...;   // 用短超时完成探测
update.timeout = Some(INSTALL_TIMEOUT);       // 只抬高下载阶段的超时
let bytes = update.download(...).await?;
```

一次 HTTP 请求即可，无需二次 `check()`，也不需要为超时问题引入任何 workaround。

### 必须实现的降级逻辑

```js
try {
  await invoke("install_update", { onEvent: channel });
} catch (e) {
  // 关键：不能停在失败态。系统代理用户、断网用户都会走到这里。
  setUpdateFailed();                       // 显示可读提示
  opener.openUrl(RELEASES_LATEST_URL);     // 自动退回旧行为
}
```

**这条是硬要求**。没有它，第 3 节描述的盲区会变成「点了没反应」的死路，
体验比现状更差。有了它，最坏情况也只是退回现在的行为。

### 现有可复用的 lang 键

`update_found` / `update_now` / `update_later` / `update_failed` 均已存在（中英双语）。
`update_now` 已从「去 GitHub 下载」改回「立即更新」/「Update now」（不再跳浏览器），
`update_failed` 改为带 `{0}` 占位以携带后端错误串。新增过程文案：
`update_checking` / `update_downloading` / `update_downloading_pct`（带 `{0}/{1}` 字节占位）/
`update_verifying` / `update_installing` / `update_failed_fallback`。
旧键 `updating`（无人引用）已删除。

---

## 6. 测试矩阵

### 可在开发机验证

| 项 | 方法 | 状态 |
|---|---|---|
| Rust 编译通过 | `cargo check --offline`（整 crate） | ✅ 已通过（~10s） |
| 离线可加 windows-sys / url / tokio | 同上 | ✅ 依赖均在本地缓存，全程离线 |
| 代理选取逻辑单测 | `cargo test --offline --lib`，13 项 | ✅ 13 passed；曾抓出 `*.github.com` 通配符残留点导致失配的真 bug |
| 前端 6 状态机走查 | headless Edge + `?update=` shim，DOM trace 断言 | ✅ 全过（found / downloading / indeterminate / verifying / installing / failing） |
| 失败自动降级 | `failing` 场景：断言 `openUrl(releases/latest)` 被调、状态栏转 error 且带后端错误串、4s 后横幅复位 | ✅ 全过 |
| 进度条**可见性**几何断言 | 量 `getBoundingClientRect`：轨道真实尺寸、填充宽 = 轨道 62%、填充色 ≠ 轨道色（light/dark） | ✅ 全过（fill 392/632；dark 100%）。**这条逼出了 5.1 的过渡时长 bug** |
| 中英 / 明暗 parity | installing 文案 zh/en、进度条 light/dark | ✅ 全过 |
| lang 键交叉引用 | `audit-xref.js`（i18n 键、DOM id、CSS class、`<use>` symbol） | ✅ 全过，无悬空引用 |
| CSS 结构 | `audit-css.js`（括号配平、z-index 层叠、图标几何） | ✅ 全过 |
| 验签拒绝篡改包 | 用错误签名触发 `verify_signature` 失败 | ⏳ 需真机/构造坏包，开发机被运营商阻断 |

> 走查台脚本：`C:/tools/nekodown-icon-work/live-preview/verify-update.js`
> （DOM 状态机 + 几何断言）、`shoot-update.js`（6 状态 × 明暗共 12 张截图）。
> shim 用 `?update=<scene>` 模拟整条更新流，`installUpdateTrace()` 记录每个
> 中间态到隐藏 `<pre>`，`--dump-dom` 读出后逐条断言——验的是真实渲染，不是猜测。

### 只能在真机验证（开发机 GitHub HTTPS 被运营商阻断）

| 场景 | 预期 |
|---|---|
| 直连环境 | 下载 → 进度条 → 「安装中」→ 自动重启到新版本 |
| hosts 劫持型加速器 | 同上 |
| Clash TUN 模式 | 同上 |
| **Clash 系统代理模式** | **靠注册表代理生效**，同上；若无注册表读取则会失败并降级到浏览器 |
| 完全断网 | `check` 30s 内快速失败 → 降级打开浏览器 → 可读提示 |
| 下载中途断网 | 失败 → 降级；因先 `download()` 到内存再 `install()`，不落残缺临时文件 |

> 最后一组是本次实施**最需要真机确认**的场景，也是开发机无法覆盖的。
> 尤其「Clash 系统代理模式」直接验证第 3 节注册表代理回填是否真正生效。


---

## 7. 运维前提与风险

启用自动更新会引入几个当前**不存在**的新风险，实施前必须接受。
本节结论均已对源码/配置实测核实，核实方式随条列出。

### 7.1 签名私钥成为单点故障

Tauri 官方文档原话：
> *"if you lose this key you will NOT be able to publish new updates to the users that have the app already installed"*

- 当前：私钥只影响 CI 能否构建，丢了改配置即可
- 启用后：**私钥丢失 = 全体已装用户永久失联**，只能逐个通知手动重装

**本机的实测情况（重要）**：开发机上搜不到任何私钥副本——
`~/.tauri/` 不存在，全盘无 `.tauri-keys*` / `*minisign*` 文件，
环境变量 `TAURI_SIGNING_PRIVATE_KEY` 未设置，`git ls-files` 中无任何密钥文件
（`.gitignore:33-35` 已覆盖 `.tauri-keys` / `.tauri-keys.pub`，仓库干净）。

这说明私钥**只存在于 GitHub Actions secrets 里，本地没有离线备份**。
GitHub secrets 写入后**无法读回**（只能覆盖），所以一旦那份 secret 被误删、
仓库被转移/删除、或账号丢失，密钥就永久消失。

> ⚠️ 未能核实：`TAURI_SIGNING_PRIVATE_KEY` / `..._PASSWORD` 当前是否真的在 secrets 中。
> 本机 `gh auth status` 报 keyring token 失效，`api.github.com` 返回 502（运营商阻断），
> 无法列出 secrets。**这一项必须由维护者在网页端亲自确认。**
> 间接证据是 v3.4.1–v3.5.0 的 release 都产出了 `.sig` 文件，说明历史上 secret 是在位的。

**要求**：生成一份离线备份（加密 U 盘 / 密码管理器附件），
并把 key ID `493E2507B666C673` 与备份位置记进 `RELEASING.md`。

### 7.2 pubkey 烧进二进制，无法轮换

`tauri.conf.json` 里的 pubkey 编译进 exe，旧客户端不会自动接受新 key。

**无法做双钥重叠轮换**——已核实插件的配置结构
（`tauri-plugin-updater-2.10.1/src/config.rs:101`）：

```rust
pub struct Config {
    ...
    pub endpoints: Vec<Url>,
    pub pubkey: String,        // ← 单个字符串，不是数组
}
```

`endpoints` 是 `Vec`（可多路回退），`pubkey` 却是单值。
所以不存在「同时信任新旧两把钥」的过渡窗口。
换钥的唯一路径是**先发一轮过渡版本**：

1. 版本 N（旧钥）→ 版本 N+1：N+1 里**同时**做两件事——
   仍用旧钥签名（让 N 的用户能升上来），但 `tauri.conf.json` 的 pubkey 已改成新钥；
2. 版本 N+1 → N+2：起改用新钥签名。
3. 只有装到 N+1 及以上的用户能继续收到更新；仍停在 ≤N 的用户会失联。

当前 pubkey（key ID `493E2507B666C673`）自 `3a14cb3`(v3.4.1) 引入后从未变更过。

### 7.3 GitHub 账号成为最高价值资产

账号沦陷 + 触发 CI 即可向全体用户静默推送。要求账号开 2FA。

**但注意**：账号沦陷时攻击者能做的远不止这些（改 README、改仓库代码、发钓鱼 release）。
手动路径那点「额外安全」，在已全面沦陷的账号面前不算增量。

### 7.4 CI 供应链：第三方 action 未固定到 commit SHA

`release.yml` 里三个第三方 action 都用**可变 tag**：

| 行 | 引用 | 风险 |
|---|---|---|
| 17 | `actions/checkout@v4` | 官方，风险较低但仍可变 |
| 20 | `dtolnay/rust-toolchain@stable` | **个人账号仓库**，且 `@stable` 连 tag 都不是固定版本号 |
| 23 | `Swatinem/rust-cache@v2` | 个人账号仓库 |

这些 action 与后续持有 `TAURI_SIGNING_PRIVATE_KEY` 的构建步骤
运行在**同一个 job、同一台 runner**上。若某个 action 的 tag 被重新指向恶意代码
（账号被盗或维护者作恶），它可以污染工具链/缓存，
等构建步骤带着签名私钥跑起来时再把密钥外带。

**修复**：固定到 commit SHA（OpenSSF/SLSA 的标准建议），例如
`actions/checkout@<40位SHA>  # v4.x.y`。
另可考虑把 `dtolnay/rust-toolchain` 换成官方 `rustup` 直接安装，减少一个第三方依赖。

> ⚠️ 本次实施**未能完成此项修复**：开发机访问 `github.com` 超时（运营商阻断），
> 取不到真实 SHA。SHA 必须逐个核实后填入，**绝不可猜测或编造**——
> 填错会让 workflow 在 checkout 阶段直接失败。

在能访问 GitHub 的网络下取 SHA（注意 annotated tag 要解引用到 commit）：

```powershell
gh api repos/actions/checkout/git/ref/tags/v4 --jq '.object.sha'
# 若返回对象的 type 是 "tag" 而非 "commit"，再解一层：
gh api repos/actions/checkout/git/tags/<上一步SHA> --jq '.object.sha'

gh api repos/dtolnay/rust-toolchain/git/ref/tags/stable --jq '.object.sha'
gh api repos/Swatinem/rust-cache/git/ref/tags/v2 --jq '.object.sha'
```

pin 之后再加 dependabot，让 SHA 能自动跟进上游（它会在 PR 里同步更新 SHA 与注释）：

```yaml
# .github/dependabot.yml
version: 2
updates:
  - package-ecosystem: github-actions
    directory: /
    schedule: { interval: weekly }
```

仓库当前**没有** dependabot / renovate 配置，即无任何自动化依赖跟进。

### 7.5 已核实为**安全**的三点（不必再担心）

1. **draft 是真闸门**。endpoint 是
   `https://github.com/Arcohyp/NekoDown/releases/latest/download/latest.json`，
   `/releases/latest/` 只解析**已发布**的 release，draft 不可见。
   `release.yml:86` 用 `gh release create --draft`，
   所以「推 tag → 自动全网推送」不成立，中间**必须有人手动 publish**。
   这道人工确认要保留。
2. **空签名会 fail-closed**。`verify_signature`（updater.rs:1453-1463）
   先 `base64_to_string(release_signature)` 再 `Signature::decode(...)`，
   `release.yml:179` 那个「找不到 .sig 就写空串」的分支
   会让 decode 失败并返回 `Err`，更新被拒绝——不会静默放行无签名的包。
3. **权限已最小化**。`release.yml:11-12` 把 `permissions` 限定为
   `contents: write`（job 级而非仓库默认的全权限），
   私钥也只注入到构建那一个 step 的 `env`（第 32-34 行），未全局暴露。

---

## 8. 安全性对比结论

| | 验签 | 落盘路径 | 执行远端内容 | 失败模式 |
|---|---|---|---|---|
| 旧实现（≤ v3.4.1） | ❌ 完全无 | 完全可预测 + `fs::write` 覆盖 | ✅ 是 | **静默中招** |
| 现状（≥ v3.4.2） | 用户不会验 | 不适用 | ❌ **无此代码路径** | 无 |
| 插件原生自动更新 | ✅ minisign 强制 | 随机目录 + 独占创建 | ✅ 是（验签后） | 下载失败 → 可降级 |

**关键洞察**：手动路径**并不比自动更新更安全**，只是**攻击面更小**。
release 里那个 `.sig` 文件，手动下载的用户**从来不校验**。
手动路径的实际信任保证是「我相信 GitHub 这个域名」，而非「我验证了这个包的签名」。
若有人做 TLS 拦截（某些加速器会装自签根证书），手动下载会被静默替换，用户毫无察觉；
而自动更新有 minisign 兜底 —— 攻击者拿不到私钥就签不出合法包。

所以准确的表述是：
- 手动 = 攻击面为零，但把验证责任推给一个不会执行验证的人
- 自动 = 信任模型更强，但引入私钥单点故障与 pubkey 轮换负担

---

## 9. 附录：证据索引

所有结论均来自本地 cargo 缓存源码与实测编译产物，非网络资料。

```
~/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/
├── tauri-plugin-updater-2.10.1/
│   ├── Cargo.toml:96-102          reqwest default-features = false
│   ├── src/updater.rs:652-715     download()：流式 + 验签
│   ├── src/updater.rs:712         verify_signature（落盘前）
│   ├── src/updater.rs:723-730     download_and_install
│   ├── src/updater.rs:787-866     install_inner（Windows）
│   ├── src/updater.rs:854-865     ShellExecuteW + process::exit(0)
│   ├── src/updater.rs:242/248     UpdaterBuilder::proxy / no_proxy
│   ├── src/updater.rs:628-630     Update.proxy / no_proxy 为 pub 字段
│   ├── src/commands.rs:155-162    JS 命令不接受 proxy
│   ├── src/commands.rs:14-26      DownloadEvent { Started, Progress, Finished }
│   ├── src/config.rs:36-45        nsis_args()：Passive → ["/P","/R"]
│   ├── src/config.rs:91-104       Config 无 proxy 字段
│   └── permissions/default.toml   allow-download-and-install 等
├── reqwest-0.13.3/
│   ├── Cargo.toml:113-118         default 含 system-proxy
│   ├── Cargo.toml:174-177         rustls-no-provider → rustls-platform-verifier
│   ├── Cargo.toml:185             system-proxy → hyper-util/client-proxy-system
│   └── src/async_impl/client.rs:411-412   auto_sys_proxy → ProxyMatcher::system()
├── hyper-util-0.1.20/
│   ├── Cargo.toml:75-78           client-proxy-system → windows-registry
│   ├── Cargo.toml:257-259         windows-registry 为 optional
│   └── src/client/proxy/matcher.rs:238-249   from_system()
│   └── src/client/proxy/matcher.rs:662-700   win::with_system()（读注册表）
└── windows-sys-0.59.0/            已在依赖树，离线可用
```

实测产物核对：

```
gui-tauri/src-tauri/target/release/deps/
  rustls_platform_verifier  → 3 个    （TLS 用系统证书库）
  webpki_roots              → 0 个    （非硬编码根证书）
  windows_registry          → 0 个    （证实 system-proxy 未启用）
Cargo.lock 中 windows-registry → 不存在
```
