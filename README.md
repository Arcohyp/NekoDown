# NekoDown

**涓撲负 NekoGAL 浼樺寲鐨?Cloudreve 鍒嗕韩閾炬帴涓嬭浇宸ュ叿**

[English](docs/README_EN.md) | 涓枃

鎻愪緵鍘熺敓 GUI 鍜屽懡浠よ涓ょ浣跨敤鏂瑰紡锛岃嚜鍔ㄨ皟鐢?aria2 澶氱嚎绋嬩笅杞斤紝鏀寔涓棩鏂囨枃浠跺悕銆佹柇鐐圭画浼犮€佺鐩樼┖闂存鏌ャ€佽嚜鍔ㄩ噸璇曘€?

> 馃惥 **鏈伐鍏烽拡瀵?[NekoGAL](https://www.nekogal.com/) 娣卞害浼樺寲**锛屽畬缇庢敮鎸佸叾 Cloudflare R2 瀛樺偍鍚庣銆佸ぇ鏂囦欢涓嬭浇鍙婁腑鏂?鏃ユ枃鏂囦欢鍚嶅鐞嗐€?

---

## 鉁?鐗规€?

- 馃獰 **鍘熺敓 GUI**锛圱auri + WebView2锛夛細鏆楄壊/浜壊鍙屼富棰樺垏鎹紝鍗曟枃浠?.exe 浠呯害 5 MB
- 馃摝 **鍗曟枃浠惰繍琛?*锛歚nekodown-gui.exe` 鍐呯疆鍏ㄩ儴鑴氭湰涓庤瑷€鍖咃紝棣栨鍚姩鑷姩閲婃斁锛屾棤闇€鎼哄甫 `lib/` 鏂囦欢澶?
- 馃尶 **缁胯壊浼樺厛**锛氶噴鏀句綅缃窡闅?exe 鎵€鍦ㄧ洰褰曪紙妗岄潰銆乁鐩樺潎鍙級锛涜嫢鐩綍鍙鍒欒嚜鍔?fallback 鍒?`%LOCALAPPDATA%`
- 鈱笍 **鍛戒护琛岀増鏈?*锛圥owerShell锛夛細绾?ps1 鑴氭湰锛岀豢鑹蹭究鎼猴紝闆朵緷璧?
- 馃殌 **澶氱嚎绋嬪姞閫?*锛歛ria2 澶氳繛鎺ヤ笅杞斤紝鍙厤缃?1-64 绾跨▼
- 馃摝 **鑷姩瀹夎 aria2**锛氶娆¤繍琛岃嚜鍔ㄤ笅杞藉埌 `tools/aria2/`锛屾棤闇€鎵嬪姩閰嶇疆
- 馃實 **涓嫳鍙岃**锛氶粯璁ゆ寜绯荤粺璇█鍒囨崲锛屽彲鎵嬪姩鎸囧畾 `zh-CN` / `en-US`
- 馃攧 **鏂偣缁紶**锛氭娴?`.aria2` 鎺у埗鏂囦欢锛屼腑鏂悗鑷姩鎭㈠
- 馃洝锔?**瀹夊叏鏂囦欢鍚?*锛氳嚜鍔ㄦ浛鎹?Windows 闈炴硶瀛楃涓庝繚鐣欏悕锛圕ON/PRN鈥︼級
- 馃捑 **纾佺洏绌洪棿妫€鏌?*锛氫笅杞藉墠鑷姩楠岃瘉鍙敤绌洪棿

### 馃帹 涓婚棰勮

| Neko Dark | Neko Light |
|:---------:|:----------:|
| ![Neko Dark](docs/ui_theme_neko.png) | ![Neko Light](docs/ui_theme_sakura.png) |

---

## 馃摜 涓嬭浇

鍒?[GitHub Releases](https://github.com/Arcohyp/NekoDown/releases) 涓嬭浇鏈€鏂扮増锛?

| 鏂囦欢 | 鐢ㄩ€?|
|---|---|
| `NekoDown_x.y.z_x64-setup.exe` | **NSIS 瀹夎鍣?*锛堟帹鑽愶級锛岃嚜鍔ㄥ垱寤哄紑濮嬭彍鍗曞揩鎹锋柟寮忎笌鍗歌浇鍏ュ彛 |
| `nekodown-gui.exe` | **鍗曟枃浠?GUI**锛屼笅杞藉埌浠绘剰浣嶇疆鍙屽嚮杩愯锛岄娆″惎鍔ㄨ嚜鍔ㄩ噴鏀炬墍闇€鏂囦欢 |
| `NekoDown_x.y.z_x64-portable.zip` | **瀹屾暣渚挎惡鍖?*锛屽惈 CLI 宸ュ叿锛坄neko-down.ps1` + `lib/`锛夛紝缁胯壊鍏嶅畨瑁?|

---

## 馃殌 蹇€熷紑濮?

### GUI 鐢ㄦ埛

1. 鍙屽嚮 `NekoDown_x.y.z_x64-setup.exe` 瀹夎锛屾垨鐩存帴鎶?`nekodown-gui.exe` 鏀惧埌浠绘剰鐩綍
2. 鍚姩 NekoDown锛屾妸 Cloudreve 鍒嗕韩閾炬帴绮樿创鍒伴《閮ㄨ緭鍏ユ
3. 鐐?**Parse**锛屾枃浠跺垪琛ㄥ姞杞藉畬鍚庣偣 **寮€濮嬩笅杞?*
4. 鍙充笂瑙?馃帹 鎸夐挳鍒囨崲涓婚

> 鍗充娇鍙鍒朵簡鍗曚釜 `nekodown-gui.exe`锛岄娆″惎鍔ㄤ篃浼氳嚜鍔ㄩ噴鏀炬墍闇€鐨?`lib/` 鑴氭湰鍜?`lang.json`锛堜紭鍏堟斁鍦?exe 鏃佽竟锛岃嫢涓嶅彲鍐欏垯鏀惧埌 `%LOCALAPPDATA%\NekoDown`锛夈€?

鏀寔鐨勯摼鎺ユ牸寮忥細

```
https://pan.nekogal.top/s/xxxxx
https://pan.nekogal.top/home?path=cloudreve%3A%2F%2Fxxxxx%40share
https://share.nekogal.top/home?path=cloudreve%3A%2F%2Fxxxxx%40share
https://pan.xxx.com/s/xxxxx        (浠讳綍 Cloudreve v4 瀹炰緥)
```

### 鍛戒护琛岀敤鎴?

```powershell
# 浜や簰妯″紡
.\neko-down.ps1

# 鐩存帴浼犻摼鎺?
.\neko-down.ps1 -ShareLink "https://pan.nekogal.top/s/yE4u7"

# 鎸囧畾鐩綍鍜岀嚎绋嬫暟
.\neko-down.ps1 -ShareLink "..." -OutputDir "D:\Downloads" -Aria2Connections 32
```

鎴栧弻鍑绘牴鐩綍鐨?`鍙屽嚮杩愯.cmd`銆?

---

## 鈿欙笍 閰嶇疆

缂栬緫 `config.json`锛圙UI 涓?CLI 鍏辩敤锛夛細

```json
{
  "defaultOutputDir": "C:\\NekoDown\\downloads",
  "defaultConnections": 16,
  "autoRetry": true,
  "maxRetries": 3,
  "logEnabled": true,
  "checkDiskSpace": true,
  "minFreeSpaceGB": 2,
  "proxy": "",
  "language": "auto"
}
```

| 瀛楁 | 璇存槑 | 榛樿 |
|---|---|---|
| `defaultOutputDir` | 榛樿涓嬭浇鐩綍 | `<瀹夎鐩綍>/downloads` |
| `defaultConnections` | aria2 杩炴帴鏁?(1-64) | `16` |
| `maxRetries` | 澶辫触閲嶈瘯娆℃暟 | `3` |
| `proxy` | HTTP 浠ｇ悊 | `""` |
| `language` | `auto` / `zh-CN` / `en-US` | `auto` |

GUI 鍐呯殑璁剧疆闈㈡澘浼氫互鍥惧舰鍖栧舰寮忓悓姝ヨ繖浠介厤缃€?

---

## 馃彈锔?鏋舵瀯

```
NekoDown/
鈹溾攢鈹€ neko-down.ps1            CLI 鍏ュ彛锛?25 琛岃杽澹筹紝dot-source lib/*锛?
鈹溾攢鈹€ config.json              鍏变韩閰嶇疆
鈹溾攢鈹€ lang.json                涓嫳鍙岃瀛楀吀锛?25 keys锛?
鈹溾攢鈹€ lib/
鈹?  鈹溾攢鈹€ core.ps1             涓嬭浇鏍稿績锛圓PI銆乤ria2銆丼tart-FileDownload锛?
鈹?  鈹溾攢鈹€ i18n.ps1             鏈湴鍖栵紙L 鍑芥暟 + lang.json 鍔犺浇锛?
鈹?  鈹溾攢鈹€ log.ps1              Logger 绫?+ 鎺у埗鍙拌緭鍑哄姪鎵?
鈹?  鈹斺攢鈹€ tauri-bridge.ps1     渚?Rust 璋冪敤鐨?JSON-lines 妗ユ帴
鈹溾攢鈹€ gui-tauri/               Tauri 2 GUI 椤圭洰
鈹?  鈹溾攢鈹€ src/                 鍓嶇 (HTML + CSS + JS)
鈹?  鈹斺攢鈹€ src-tauri/           鍚庣 (Rust)
鈹斺攢鈹€ 鍙屽嚮杩愯.cmd              CLI 鍚姩鍣?
```

GUI 閲囩敤 Tauri 鏋舵瀯锛歊ust 鍚庣璐熻矗 GUI 澹冲瓙銆佽繘绋嬬紪鎺掑拰璧勬簮鍒嗗彂锛涗笅杞藉疄闄呯敱 PowerShell 绔鐢?`lib/` 瀹屾垚銆俁ust 渚у湪缂栬瘧鏃跺皢 `lib/*.ps1` 涓?`lang.json` 閫氳繃 `include_str!` 宓屽叆浜岃繘鍒讹紝棣栨鍚姩鑷姩閲婃斁鍒扮鐩橈紙缁胯壊浼樺厛锛岀洰褰曚笉鍙啓鏃?fallback 鍒?`%LOCALAPPDATA%`锛夈€傚墠绔€氳繃 `invoke()` 璋?Rust 鍛戒护锛岃繘搴﹂€氳繃 Tauri event 瀹炴椂鍥炴祦鍒?ProgressBar銆?

---

## 馃敡 浠庢簮鐮佹瀯寤?

### CLI

鏃犻渶鏋勫缓锛岀洿鎺ヨ繍琛?`.\neko-down.ps1`銆?

### GUI

闇€瑕侊細

- [Rust](https://rustup.rs/)锛坮ustup 涓€閿锛?
- [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)锛堝惈"浣跨敤 C++ 鐨勬闈㈠紑鍙?宸ヤ綔璐熻浇锛?
- WebView2 杩愯鏃讹紙Win10/11 鑷甫锛?

```powershell
cd gui-tauri
cargo install tauri-cli --locked
cargo tauri dev          # 寮€鍙戞ā寮忥紙鐑噸杞斤級
cargo tauri build        # 鍑?release .exe + NSIS 瀹夎鍣?
```

鏋勫缓浜х墿鍦?`gui-tauri/src-tauri/target/release/`锛?

- `nekodown-gui.exe` 鈥?渚挎惡鍙墽琛?
- `bundle/nsis/NekoDown_*_x64-setup.exe` 鈥?NSIS 瀹夎鍣?

---

## 鉂?甯歌闂

### 鍙屽嚮 .cmd 鍚庣獥鍙ｉ棯閫€

CLI 妯″紡涓嬶細妫€鏌?`logs/` 閲岀殑鏃ュ織锛岄€氬父鏄?aria2 鑷姩瀹夎澶辫触锛堥娆¤繍琛岄渶瑕佽仈缃戯級銆傛墜鍔ㄥ畨瑁咃細`winget install aria2.aria2`銆?

### 涓嬭浇鎻愮ず 403 Forbidden

NekoGAL 鐨?R2 瀛樺偍鏈夋椂瀵瑰崟涓€ IP 闄愰€燂紱鑴氭湰宸查厤缃祻瑙堝櫒绾ц姹傚ご銆傚缓璁寕浠ｇ悊鎴栨崲鏃舵銆?

### GUI 娌″弽搴?/ 鐧藉睆

妫€鏌?WebView2 鏄惁瀹夎锛歚Get-AppxPackage Microsoft.WebView2`銆俉in10 杈冭€佺増鏈彲鑳介渶瑕佸崟鐙涓€涓嬶細https://developer.microsoft.com/microsoft-edge/webview2/

### 涓棩鏂囨枃浠跺悕涔辩爜

`v3.0+` 寮哄埗 UTF-8銆傚鏋滄棫 Windows 杩樻槸涔辩爜锛屽幓"鍖哄煙璁剧疆 鈫?绠＄悊 鈫?鏇存敼绯荤粺鍖哄煙璁剧疆"鍕鹃€?浣跨敤 Unicode UTF-8 鎻愪緵鍏ㄧ悆璇█鏀寔"銆?

### 鎯充笅杞?NekoGAL 涔嬪鐨?Cloudreve 缃戠洏锛?

鏀寔銆侾arse-ShareLink 鑷姩璇嗗埆 `https://pan.xxx.com/s/xxxxx` 浠讳綍 Cloudreve v4 瀹炰緥銆?

---

## 馃摑 鏇存柊鏃ュ織

璇﹁
### v3.5.0 (2026-11-30)

- (TODO: fill release notes)
 [GitHub Releases](https://github.com/Arcohyp/NekoDown/releases)銆?


### v3.4.3 (2026-06-10)

- 鈴憋笍 **aria2 瓒呮椂淇濇姢**锛氭坊鍔?`--timeout=60`銆乣--connect-timeout=30`锛岄槻姝㈢綉缁滄寕璧峰鑷翠笅杞芥棤闄愬崱浣?
- 鉃?**涓嬭浇涓拷鍔犱换鍔?*锛氳В鏋愭柊閾炬帴鍚庡彲鐩存帴杩藉姞鍒板綋鍓嶄笅杞介槦鍒楋紝鏃犻渶绛夊緟鍏ㄩ儴瀹屾垚
- 馃敂 **鍗′綇妫€娴?*锛?0 绉掓棤杩涘害鏇存柊鑷姩鎻愮ず"鐤戜技鍗′綇"
- 馃毆 **鍏抽棴鎻愮ず**锛氶€€鍑哄脊绐楀鍔犲皬瀛楁彁绀?閫€鍑哄皢缁堟鎵€鏈夋鍦ㄨ繘琛岀殑涓嬭浇"
- 馃帹 **涓婚淇**锛氭繁娴呰壊涓婚涓嬫寜閽偓鍋滈鑹查€傞厤锛屾枃瀛楀缁堟竻鏅板彲璇?
- 馃悰 **绌?path 淇**锛欳loudreve API 杩斿洖鐨勬枃浠剁己灏?path 鏃惰嚜鍔ㄦ瀯寤?fallback锛岃В鍐?鍙傛暟涓嶈兘涓虹┖"閿欒

### v3.4.2 (2026-06-07)

- 馃敀 **绉婚櫎鑷姩鏇存柊**锛氬叧闂嚜鍔ㄤ笅杞藉畨瑁呭姛鑳斤紝鏀逛负鎻愮ず鐢ㄦ埛鍓嶅線 GitHub Releases 鎵嬪姩涓嬭浇锛屾秷闄ゆ湭绛惧悕 EXE 鎵ц鐨?RCE 椋庨櫓
- 馃洝锔?**瀹夊叏鍔犲浐**锛歚Sanitize-FileName` 澧炲姞 Unicode 鍏ㄨ鏂滄潬杩囨护锛學indows 淇濈暀鍚嶆鏌ヨˉ鍏?`CLOCK$`/`COM0`/`LPT0`

### v3.4.1 (2026-05-17)

- 馃悰 **淇鑷姩鏇存柊宕╂簝**锛氶噸鍐?install_update锛岀粫杩囩鍚嶉獙璇佸穿婧?
- 馃敡 **寮曞叆绛惧悕瀵嗛挜**锛歂SIS 瀹夎鍣ㄦ坊鍔犵鍚嶏紝鏀寔 /UPDATE 闈欓粯鏇存柊
- 馃帹 **鍒嗕韩淇℃伅鏄剧ず淇**锛氶暱鏂囦欢鍚嶆孩鍑虹渷鐣ャ€乬rid 甯冨眬浼樺寲

### v3.4.0 (2026-05-17)

- 馃帀 **閲嶅鏂囦欢妫€娴?*锛氫笅杞藉墠鑷姩妫€鏌ヨ緭鍑鸿矾寰勶紝宸叉湁鏂囦欢璺宠繃
- 馃Ч **娓呴櫎閾炬帴鎸夐挳**锛歅arse 鏃佹柊澧?鉁?鎸夐挳涓€閿竻绌鸿緭鍏ユ
- 馃敀 **鑷姩绮樿创鏀剁揣**锛氶檺瀹?/s/ 鍚?4-8 浣嶅瓧姣嶆暟瀛?
- 馃摝 **涓€閿彂鐗堣剼鏈?*锛氭柊澧?`scripts/bump-version.ps1`

> 鏇存棭鐗堟湰璇﹁ [GitHub Releases](https://github.com/Arcohyp/NekoDown/releases)銆?

---

## 鈿狅笍 娉ㄦ剰

- Cloudreve 涓存椂涓嬭浇閾炬帴绾?1 灏忔椂鏈夋晥锛岃剼鏈嚜鍔ㄥ埛鏂?
- 閮ㄥ垎鏉€姣掕蒋浠跺彲鑳借鎶?PowerShell 鑴氭湰锛岃娣诲姞淇′换
- 鐗堟潈褰掑師浣滆€咃紝鏈伐鍏蜂粎渚涗笅杞借嚜宸辨湁鏉冭闂殑鍐呭

---

**Made with 馃惥 for the [NekoGAL](https://www.nekogal.com/) community.**
