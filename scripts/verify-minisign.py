#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
verify-minisign.py — 零依赖离线验证 Tauri/minisign 签名

用途：在没有 minisign CLI、没有网络、没有任何加密库的机器上，确认
      「release 里的 .exe / .sig」与「tauri.conf.json 里烧死的 pubkey」是否配对。

为什么需要它：pubkey 在编译期写进二进制，无法轮换（见 docs/UPDATE_STRATEGY.md 7.2）。
              一旦发错 release，存量用户会验签失败或装上非预期构建。发布前必须自证。

依赖：仅 Python 3.8+ 标准库（hashlib 提供 sha512 与 blake2b）。
      Ed25519 验签为纯 Python 实现，见下方 SELF-TEST。

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
SELF-TEST 是本脚本可信度的唯一依据，务必先跑：

    python scripts/verify-minisign.py --selftest

它用 minisign-verify-0.2.5 crate 源码中内嵌的两组官方向量
（legacy `Ed` 与 prehashed `ED`）验证本实现。两组全过 → 实现正确。
任何一组失败 → 不要用本脚本的结论。
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

常用命令：

  # 1) 验证单个产物（最常见）
  python scripts/verify-minisign.py file.exe file.exe.sig

  # 2) 用仓库里烧死的 pubkey（默认行为，可用 --pubkey 覆盖）
  python scripts/verify-minisign.py dist/nekodown-gui.exe dist/nekodown-gui.exe.sig

  # 3) 只想知道某个文件是不是「对的公钥」
  python scripts/verify-minisign.py --inspect-pubkey some.key.pub

  # 4) 判断某个文件是不是「对应的私钥」（无需解密、无需口令）
  python scripts/verify-minisign.py --identify-secret .tauri-keys

退出码：0 = 验签通过 / 1 = 验签失败 / 2 = 用法或文件错误 / 3 = 自检失败
"""

from __future__ import annotations

import argparse
import base64
import contextlib
import hashlib
import io
import os
import re
import sys
import tempfile

# ─────────────────────────────────────────────────────────────
# 仓库中烧死的 pubkey（gui-tauri/src-tauri/tauri.conf.json）
#
# ⚠ 实测陷阱：Tauri 存的是**整个 .pub 文件**（含 untrusted comment 行）
#   的 base64，解码后 114 字节、两行文本，而不是裸 42 字节 box。
#   直接把这段 base64 解出来当 box 解析会得到 114 字节而报错。
#   PublicKey.from_base64() 同时兼容两种形态。
#
# 解码后内容：
#   untrusted comment: minisign public key: 493E2507B666C673
#   RWRzxma2ByU+ScUeA/2VMYRrAQXEXtNl+tgX+2+9dUI8Bbeg9RusE4iu
# box 内 sig_alg = "Ed"（公钥侧恒为 Ed，即使签名用 prehashed ED）
# keynum 小端 = 73c666b607253e49 → key id（大端）= 493E2507B666C673
# ─────────────────────────────────────────────────────────────
REPO_PUBKEY_B64 = (
    "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDQ5M0UyNTA3QjY2NkM2NzMK"
    "UldSenhtYTJCeVUrU2NVZUEvMlZNWVJyQVFYRVh0TmwrdGdYKzIrOWRVSThCYmVnOVJ1c0U0aXUK"
)

REPO_TSCONFIG = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "gui-tauri", "src-tauri", "tauri.conf.json",
)

SIGALG_LEGACY = b"Ed"        # 0x45 0x64 — 直接对原文签名（旧版 minisign）
SIGALG_PREHASHED = b"ED"     # 0x45 0x44 — 先 BLAKE2b-512 再签名（Tauri 用这个）
BLAKE2B_OUTBYTES = 64

KEYNUM_BYTES = 8
CHK_BYTES = 32
KDF_SALTBYTES = 32
ED25519_SK_BYTES = 64
# 加密私钥 box：2+2+2+32+8+8+104 = 158
SECRETKEY_BOX_BYTES = 158
# 公钥 box：2+8+32 = 42
PUBKEY_BOX_BYTES = 42


# ═════════════════════════════════════════════════════════════
# Ed25519 验签（RFC 8032 参考实现，纯 Python）
#
# 只实现 verify——本脚本从不签名，因此不需要私钥相关运算。
# 正确性由文件末尾的 SELF-TEST 用 minisign 官方向量证明。
# ═════════════════════════════════════════════════════════════

_Q = 2 ** 255 - 19                                        # 素域
_L = 2 ** 252 + 27742317777372353535851937790883648493    # 基点阶


def _inv(x: int) -> int:
    return pow(x, _Q - 2, _Q)


_D = (-121665 * _inv(121666)) % _Q
_SQRT_M1 = pow(2, (_Q - 1) // 4, _Q)


def _x_recover(y: int) -> int:
    xx = (y * y - 1) * _inv(_D * y * y + 1)
    x = pow(xx, (_Q + 3) // 8, _Q)
    if (x * x - xx) % _Q != 0:
        x = (x * _SQRT_M1) % _Q
    if x % 2 != 0:
        x = _Q - x
    return x


_BY = (4 * _inv(5)) % _Q
_BX = _x_recover(_BY)
_B = (_BX, _BY)


def _edwards_add(P, Q):
    x1, y1 = P
    x2, y2 = Q
    k = _D * x1 * x2 * y1 * y2
    x3 = (x1 * y2 + x2 * y1) * _inv(1 + k)
    y3 = (y1 * y2 + x1 * x2) * _inv(1 - k)
    return (x3 % _Q, y3 % _Q)


def _scalarmult(P, e: int):
    """双加链，避免递归深度问题。"""
    if e < 0:
        raise ValueError("negative scalar")
    R = (0, 1)                      # 单位元
    while e:
        if e & 1:
            R = _edwards_add(R, P)
        P = _edwards_add(P, P)
        e >>= 1
    return R


def _point_decompress(s: bytes):
    if len(s) != 32:
        raise ValueError("point must be 32 bytes")
    y = int.from_bytes(s, "little") & ((1 << 255) - 1)
    x = _x_recover(y)
    if (x & 1) != ((s[31] >> 7) & 1):
        x = _Q - x
    # 曲线方程校验：-x^2 + y^2 = 1 + d x^2 y^2
    if (-x * x + y * y - 1 - _D * x * x * y * y) % _Q != 0:
        raise ValueError("point not on curve")
    return (x % _Q, y % _Q)


def _int_from_le(s: bytes) -> int:
    return int.from_bytes(s, "little")


def ed25519_verify(msg: bytes, sig: bytes, pk: bytes) -> bool:
    """RFC 8032 §5.1.7。返回 True/False，不抛异常（除非输入长度非法）。"""
    if len(sig) != 64:
        raise ValueError("signature must be 64 bytes")
    if len(pk) != 32:
        raise ValueError("public key must be 32 bytes")

    try:
        A = _point_decompress(pk)
        R = _point_decompress(sig[:32])
    except ValueError:
        return False

    S = _int_from_le(sig[32:])
    if S >= _L:
        return False

    k = _int_from_le(hashlib.sha512(sig[:32] + pk + msg).digest()) % _L
    # 检查 [S]B == R + [k]A
    return _scalarmult(_B, S) == _edwards_add(R, _scalarmult(A, k))


# ═════════════════════════════════════════════════════════════
# minisign 格式解析
# ═════════════════════════════════════════════════════════════

class MinisignError(Exception):
    pass


def _b64d(s: str) -> bytes:
    try:
        return base64.b64decode(s.strip(), validate=True)
    except Exception as exc:
        raise MinisignError(f"base64 解码失败：{exc}") from exc


def key_id_hex(keynum: bytes) -> str:
    """minisign 以小端存 key id；untrusted comment 里写的是大端十六进制。"""
    return keynum[::-1].hex().upper()


class PublicKey:
    __slots__ = ("untrusted_comment", "sig_alg", "key_id", "key")

    def __init__(self, untrusted_comment, sig_alg, key_id, key):
        self.untrusted_comment = untrusted_comment
        self.sig_alg = sig_alg
        self.key_id = key_id
        self.key = key

    @classmethod
    def from_box(cls, raw: bytes, comment: str | None = None) -> "PublicKey":
        if len(raw) != PUBKEY_BOX_BYTES:
            raise MinisignError(
                f"公钥应为 {PUBKEY_BOX_BYTES} 字节，实际 {len(raw)} 字节"
            )
        sig_alg = raw[0:2]
        if sig_alg not in (SIGALG_LEGACY, SIGALG_PREHASHED):
            raise MinisignError(f"不支持的公钥算法标记：{sig_alg!r}")
        return cls(comment, sig_alg, raw[2:10], raw[10:42])

    @classmethod
    def from_base64(cls, b64: str) -> "PublicKey":
        """
        接受两种形态（实测都会遇到）：
          A) 裸 42 字节 box 的 base64 —— 传统 minisign .pub 的第二行
          B) **整个 .pub 文件**的 base64 —— tauri.conf.json 用的就是这种，
             解码后是「untrusted comment 行 + box base64 行」两行文本

        判别方式：解码后长度等于 42 → A；否则按 UTF-8 文本拆行 → B。
        """
        raw = _b64d(b64)

        if len(raw) == PUBKEY_BOX_BYTES:
            return cls.from_box(raw)

        # 形态 B：base64 里包的是整个 .pub 文件文本
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise MinisignError(
                f"公钥 base64 解码后为 {len(raw)} 字节，既不是 "
                f"{PUBKEY_BOX_BYTES} 字节的裸 box，也不是可解析的 .pub 文本"
            ) from exc

        lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
        if len(lines) < 2:
            raise MinisignError(
                f"公钥应为 {PUBKEY_BOX_BYTES} 字节 box，或含 comment 的两行 .pub 文本；"
                f"实际解出 {len(raw)} 字节 / {len(lines)} 行"
            )

        comment = lines[0]
        if comment.startswith("untrusted comment: "):
            comment = comment[len("untrusted comment: "):]
        return cls.from_box(_b64d(lines[1]), comment)

    @classmethod
    def from_file(cls, path: str) -> "PublicKey":
        text = _read_text(path)
        lines = [ln for ln in text.splitlines() if ln.strip() != ""]
        if len(lines) < 2:
            raise MinisignError("公钥文件应至少有两行（comment + base64）")
        comment = lines[0]
        if comment.startswith("untrusted comment: "):
            comment = comment[len("untrusted comment: "):]
        return cls.from_box(_b64d(lines[1]), comment)

    def describe(self) -> str:
        return (
            f"key id      : {key_id_hex(self.key_id)}\n"
            f"algorithm   : {self.sig_alg.decode('ascii', 'replace')}\n"
            f"raw keynum  : {self.key_id.hex()}\n"
            f"ed25519 pk  : {self.key.hex()}\n"
            f"comment     : {self.untrusted_comment or '(无)'}"
        )


class Signature:
    __slots__ = ("untrusted_comment", "key_id", "signature",
                 "trusted_comment", "global_signature", "is_prehashed")

    def __init__(self, untrusted_comment, key_id, signature,
                 trusted_comment, global_signature, is_prehashed):
        self.untrusted_comment = untrusted_comment
        self.key_id = key_id
        self.signature = signature
        self.trusted_comment = trusted_comment
        self.global_signature = global_signature
        self.is_prehashed = is_prehashed

    @classmethod
    def decode(cls, text: str) -> "Signature":
        # 与 crate 行为一致：按行取，忽略行内首尾空白（Rust 测试向量里
        # base64 被折行 + 缩进，仍能通过）。
        lines = [ln.strip() for ln in text.splitlines() if ln.strip() != ""]
        if len(lines) < 4:
            raise MinisignError(
                f"签名应有 4 行（untrusted comment / sig / trusted comment / "
                f"global sig），实际 {len(lines)} 行"
            )
        untrusted_comment = lines[0]
        bin1 = _b64d(lines[1])
        trusted_comment = lines[2]
        bin2 = _b64d(lines[3])

        if len(bin1) != 74:
            raise MinisignError(f"签名主体应为 74 字节，实际 {len(bin1)} 字节")
        if len(bin2) != 64:
            raise MinisignError(f"global 签名应为 64 字节，实际 {len(bin2)} 字节")
        if not trusted_comment.startswith("trusted comment: "):
            raise MinisignError("第 3 行必须以 'trusted comment: ' 开头")

        sig_alg = bin1[0:2]
        if sig_alg == SIGALG_LEGACY:
            is_prehashed = False
        elif sig_alg == SIGALG_PREHASHED:
            is_prehashed = True
        else:
            raise MinisignError(f"不支持的签名算法标记：{sig_alg!r}")

        return cls(
            untrusted_comment[len("untrusted comment: "):]
            if untrusted_comment.startswith("untrusted comment: ")
            else untrusted_comment,
            bin1[2:10],
            bin1[10:74],
            trusted_comment[len("trusted comment: "):],
            bin2,
            is_prehashed,
        )

    @classmethod
    def from_file(cls, path: str) -> "Signature":
        return cls.decode(_read_text(path))


def _read_text(path: str) -> str:
    try:
        with open(path, "rb") as fh:
            return fh.read().decode("utf-8", "replace")
    except OSError as exc:
        raise MinisignError(f"读取 {path} 失败：{exc}") from exc


def verify_file(pub: PublicKey, sig: Signature, path: str,
                allow_legacy: bool = True, chunk: int = 1 << 20) -> None:
    """
    流式验签，与 crate 的 verify_stream 语义一致：
      prehashed → BLAKE2b-512(file) 后验签
      legacy    → 需要一次性读入全文（allow_legacy=False 时拒绝）

    抛出 MinisignError 表示失败；返回 None 表示通过。
    """
    if pub.key_id != sig.key_id:
        raise MinisignError(
            f"key id 不匹配：公钥 {key_id_hex(pub.key_id)} vs "
            f"签名 {key_id_hex(sig.key_id)}"
        )

    size = os.path.getsize(path)

    if sig.is_prehashed:
        h = hashlib.blake2b(digest_size=BLAKE2B_OUTBYTES)
        with open(path, "rb") as fh:
            while True:
                buf = fh.read(chunk)
                if not buf:
                    break
                h.update(buf)
        digest = h.digest()
    else:
        if not allow_legacy:
            raise MinisignError("legacy（非 prehashed）签名，且已禁用 legacy 支持")
        with open(path, "rb") as fh:
            digest = fh.read()

    if not ed25519_verify(digest, sig.signature, pub.key):
        raise MinisignError("文件内容签名验证失败（内容被改动，或私钥不匹配）")

    # global signature 覆盖 signature || trusted_comment
    global_msg = sig.signature + sig.trusted_comment.encode("utf-8")
    if not ed25519_verify(global_msg, sig.global_signature, pub.key):
        raise MinisignError("global signature 验证失败（trusted comment 被篡改）")

    _log(f"  文件大小      : {size:,} 字节")
    _log(f"  模式          : {'prehashed (BLAKE2b-512)' if sig.is_prehashed else 'legacy'}")
    _log(f"  trusted cmt   : {sig.trusted_comment}")


# ═════════════════════════════════════════════════════════════
# 私钥身份识别
#
# ⚠⚠ 未核实警告 ⚠⚠
# 下面的 158 字节 box 布局（字段顺序、kdf_alg 位置、keynum_sk 的加密
# 范围）是本脚本作者**凭 minisign 文档与格式惯例推断**的，未能对照
# 上游源码核实——写这段时 GitHub raw / docs.rs / static.crates.io
# 三条路径均不可达（运营商阻断 + 版本号 404）。
#
# 因此：
#   · 本函数**只能作为线索**，不能单独作为结论。
#   · 加密 box 分支不读取 key id（那段确实被口令派生密钥覆盖），
#     所以它给出的「结构合法」判断风险较低；
#   · 无口令分支直接按推断的偏移读 key id，**偏移若错则结论全错**。
#   · 唯一可靠的判定方式始终是往返签名（sign → verify round-trip），
#     见函数末尾输出的操作提示。
#
# 依据推断的 minisign 私钥 box 布局（158 字节）：
#   sig_alg(2) | kdf_alg(2) | chk_alg(2) | kdf_salt(32)
#   | kdf_opslimit(8) | kdf_memlimit(8) | keynum_sk(104)
# 其中 keynum_sk = keynum(8) | ed25519_sk(64) | chk(32)。
#
# kdf_alg == "Sc" 表示用口令加密，此时 keynum_sk 整段被 XOR 掉，
# **无法从文件里读出 key id**。这种情况下唯一可靠的判定方式是往返签名：
#   用候选私钥签一个文件 → 用已知 pubkey 验 → 通过即配对。
# ═════════════════════════════════════════════════════════════

KDF_NONE = b"\x00\x00"
KDF_SCRYPT = b"Sc"


def identify_secret(path: str, expected_pub: PublicKey) -> int:
    """
    检查候选文件是否「看起来像」对应的 minisign 私钥。
    结论仅供参考，必须用往返签名复核（见模块级警告）。
    返回退出码。
    """
    with open(path, "rb") as fh:
        raw = fh.read()

    _log(f"候选文件：{path}（{len(raw):,} 字节）")
    _log("")
    _log("⚠ 本功能依赖的私钥 box 布局**未经上游源码核实**（推断值）。")
    _log("  输出只能当线索，最终必须用往返签名确认——见本命令末尾提示。")
    _log("")

    # Tauri 常把私钥存成「单行 base64」环境变量值
    candidates: list[tuple[str, bytes]] = []
    text = raw.decode("utf-8", "replace").strip()

    if len(raw) == SECRETKEY_BOX_BYTES:
        candidates.append(("原始 158 字节 box", raw))

    # 文件形如 untrusted comment + base64
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    if len(lines) == 2 and lines[0].startswith("untrusted comment:"):
        try:
            candidates.append(("minisign 私钥文件（含 comment）", _b64d(lines[1])))
        except MinisignError:
            pass

    # 整体就是一行 base64
    if re.fullmatch(r"[A-Za-z0-9+/=\s]+", text):
        try:
            dec = _b64d(text)
            if len(dec) == SECRETKEY_BOX_BYTES:
                candidates.append(("单行 base64（TAURI_SIGNING_PRIVATE_KEY 格式）", dec))
        except MinisignError:
            pass

    if not candidates:
        _log("  ✗ 不是 minisign 私钥格式（期望 158 字节 box，或含 comment 的两行文件）")
        _log(f"    期望长度 {SECRETKEY_BOX_BYTES} 字节；"
             f"若这是公钥文件，长度应为 {PUBKEY_BOX_BYTES} 字节")
        return 1

    ok_any = False
    for label, box in candidates:
        _log(f"  解析为：{label}")
        sig_alg = box[0:2]
        kdf_alg = box[2:4]
        chk_alg = box[4:6]
        kdf_salt = box[6:38]
        opslimit = int.from_bytes(box[38:46], "little")
        memlimit = int.from_bytes(box[46:54], "little")
        keynum_sk = box[54:158]

        _log(f"    sig_alg   : {sig_alg!r}")
        _log(f"    kdf_alg   : {kdf_alg!r}"
             f"{'  (无口令保护)' if kdf_alg == KDF_NONE else '  (口令加密)' if kdf_alg == KDF_SCRYPT else ''}")
        _log(f"    chk_alg   : {chk_alg!r}")

        if kdf_alg == KDF_NONE:
            keynum = keynum_sk[0:KEYNUM_BYTES]
            match = (keynum == expected_pub.key_id)
            _log(f"    key id    : {key_id_hex(keynum)}")
            if match:
                _log(f"    ✓ key id 与目标 pubkey 一致（{key_id_hex(expected_pub.key_id)}）")
                _log("      无口令保护 → key id 明文可读，**很可能**是对应私钥")
                _log("      但这只是结构层面的推断（见上方警告），")
                _log("      仍须用往返签名确认后才能采信。")
                ok_any = True
            else:
                _log(f"    ✗ key id 不匹配（目标 {key_id_hex(expected_pub.key_id)}）")
        else:
            _log(f"    kdf_salt  : {kdf_salt.hex()}")
            _log(f"    opslimit  : {opslimit}   memlimit: {memlimit}")
            _log("    key id    : 无法读取 —— keynum_sk 整段被口令派生密钥 XOR 加密")
            _log("")
            _log("    → 结构上是合法的加密 minisign 私钥，但**无法凭文件内容确认配对**。")
            _log("      请用往返签名做权威判定（见下方提示）。")
            ok_any = True   # 结构合法，值得进一步验证

    if ok_any:
        _log("")
        _log("下一步：往返签名确认（这是唯一能证明「私钥 ↔ pubkey」配对的方法）")
        _log("  在有 minisign 或 cargo 的机器上执行：")
        _log(f"    # 方式 A：minisign CLI")
        _log(f"    echo hello > probe.txt")
        _log(f"    minisign -S -s {path} -m probe.txt")
        _log(f"    python {os.path.basename(__file__)} probe.txt probe.txt.minisig")
        _log(f"")
        _log(f"    # 方式 B：直接跑一次 tauri build，产物自带 .sig，再用本脚本验")
        _log(f"    # 只要用仓库 pubkey 能验通过，就证明私钥是对的")
    return 0 if ok_any else 1


# ═════════════════════════════════════════════════════════════
# SELF-TEST — 向量取自 minisign-verify-0.2.5/src/lib.rs 的
#             #[test] fn verify() 与 fn verify_prehashed()
#             这是 minisign 官方发布的真实测试数据。
# ═════════════════════════════════════════════════════════════

VEC_PUBKEY_B64 = "RWQf6LRCGA9i53mlYecO4IzT51TGPpvWucNSCh1CBM0QTaLn73Y7GFO3"

VEC_LEGACY_SIG = """untrusted comment: signature from minisign secret key
RWQf6LRCGA9i59SLOFxz6NxvASXDJeRtuZykwQepbDEGt87ig1BNpWaVWuNrm73YiIiJbq71Wi+dP9eKL8OC351vwIasSSbXxwA=
trusted comment: timestamp:1555779966\tfile:test
QtKMXWyYcwdpZAlPF7tE2ENJkRd1ujvKjlj1m9RtHTBnZPa5WKU5uWRs5GoP5M/VqE81QFuMKI5k/SfNQUaOAA=="""

VEC_PREHASHED_SIG = """untrusted comment: signature from minisign secret key
RUQf6LRCGA9i559r3g7V1qNyJDApGip8MfqcadIgT9CuhV3EMhHoN1mGTkUidF/z7SrlQgXdy8ofjb7bNJJylDOocrCo8KLzZwo=
trusted comment: timestamp:1556193335\tfile:test
y/rUw2y8/hOUYjZU71eHp/Wo1KZ40fGy2VJEDl34XMJM+TX48Ss/17u3IvIfbVR1FkZZSNCisQbuQY+bHwhEBg=="""


def selftest() -> bool:
    ok = True

    def check(name: str, cond: bool) -> None:
        nonlocal ok
        _log(f"  {'✓' if cond else '✗'} {name}")
        if not cond:
            ok = False

    _log("Ed25519 自检（向量来源：minisign-verify-0.2.5 crate 单元测试）")

    pub = PublicKey.from_base64(VEC_PUBKEY_B64)
    check(f"公钥解析（key id {key_id_hex(pub.key_id)}）",
          key_id_hex(pub.key_id) == "E7620F1842B4E81F")

    # ── legacy（对原文 "test" 直接签名）──
    sig_legacy = Signature.decode(VEC_LEGACY_SIG)
    check("legacy 签名：算法标记 Ed", sig_legacy.is_prehashed is False)
    check("legacy 签名：正确内容 'test' 通过",
          ed25519_verify(b"test", sig_legacy.signature, pub.key))
    check("legacy 签名：错误内容 'Test' 被拒绝",
          not ed25519_verify(b"Test", sig_legacy.signature, pub.key))
    check("legacy 签名：global signature 通过",
          ed25519_verify(sig_legacy.signature + sig_legacy.trusted_comment.encode(),
                         sig_legacy.global_signature, pub.key))
    check("legacy 签名：key id 匹配", sig_legacy.key_id == pub.key_id)

    # ── prehashed（对 BLAKE2b-512("test") 签名）──
    sig_ph = Signature.decode(VEC_PREHASHED_SIG)
    check("prehashed 签名：算法标记 ED", sig_ph.is_prehashed is True)
    digest = hashlib.blake2b(b"test", digest_size=BLAKE2B_OUTBYTES).digest()
    check("prehashed 签名：BLAKE2b-512('test') 通过",
          ed25519_verify(digest, sig_ph.signature, pub.key))
    bad = hashlib.blake2b(b"Test", digest_size=BLAKE2B_OUTBYTES).digest()
    check("prehashed 签名：错误内容被拒绝",
          not ed25519_verify(bad, sig_ph.signature, pub.key))
    check("prehashed 签名：global signature 通过",
          ed25519_verify(sig_ph.signature + sig_ph.trusted_comment.encode(),
                         sig_ph.global_signature, pub.key))

    # ── 负向：随机/篡改必须失败（防止实现恒真）──
    tampered = bytearray(sig_ph.signature)
    tampered[0] ^= 0x01
    check("负向：签名字节被篡改 → 拒绝",
          not ed25519_verify(digest, bytes(tampered), pub.key))
    check("负向：签名 key id 与仓库 pubkey 不匹配 → 可区分",
          PublicKey.from_base64(REPO_PUBKEY_B64).key_id != sig_ph.key_id)

    # ── Tauri pubkey 形态：整文件 base64（实测陷阱，非裸 box）──
    repo = PublicKey.from_base64(REPO_PUBKEY_B64)
    check("仓库 pubkey：Tauri 整文件 base64 形态可解析",
          repo.key is not None and len(repo.key) == 32)
    check("仓库 pubkey：key id = 493E2507B666C673",
          key_id_hex(repo.key_id) == "493E2507B666C673")
    check("仓库 pubkey：公钥侧算法标记为 Ed",
          repo.sig_alg == SIGALG_LEGACY)
    check("仓库 pubkey：与 tauri.conf.json 中的值一致",
          _repo_pubkey_matches_config(repo))
    check("负向：全零签名 → 拒绝",
          not ed25519_verify(digest, b"\x00" * 64, pub.key))
    check("负向：空签名 → 抛错（fail closed）",
          _raises_on_empty())

    # ── verify_file 端到端：走真实的文件读取 / 分块哈希 / global 签名路径 ──
    # 官方向量的被签内容就是字面量 b"test"，可直接落盘复用。
    ok = _selftest_verify_file(pub, sig_legacy, sig_ph, digest) and ok

    _log("")
    _log("自检结果：" + ("全部通过 —— 本脚本的验签结论可信" if ok
                        else "存在失败 —— 不要采信本脚本的任何结论"))
    return ok


def _raises_on_empty() -> bool:
    try:
        Signature.decode("")
        return False
    except MinisignError:
        return True


def _selftest_verify_file(pub: PublicKey, sig_legacy: Signature,
                          sig_ph: Signature, ph_digest: bytes) -> bool:
    """
    端到端验证 verify_file()，覆盖真实产物验签会走的代码路径：
      - 从磁盘分块读取 + BLAKE2b-512 流式哈希（大文件靠这条路径）
      - legacy 全量读取分支
      - global signature 覆盖 trusted comment 的二次验签
      - key id 不匹配 / 内容被篡改 的拒绝路径

    官方向量的被签内容就是字面量 b"test"，因此可以直接落盘复用它。
    verify_file 会打印进度，这里重定向 stdout 避免污染自检输出。
    """
    ok = True

    def check(name: str, cond: bool) -> None:
        nonlocal ok
        _log(f"  {'✓' if cond else '✗'} {name}")
        if not cond:
            ok = False

    with tempfile.TemporaryDirectory() as td:
        good = os.path.join(td, "test.bin")
        with open(good, "wb") as fh:
            fh.write(b"test")

        def run(path: str, sig: Signature, **kw) -> bool:
            """返回 True 表示 verify_file 通过（未抛 MinisignError）。"""
            with contextlib.redirect_stdout(io.StringIO()):
                try:
                    verify_file(pub, sig, path, **kw)
                except MinisignError:
                    return False
            return True

        # chunk=1 强制走多次 update，证明流式哈希拼接正确
        check("verify_file：prehashed 分块哈希（chunk=1）通过",
              run(good, sig_ph, chunk=1))
        check("verify_file：prehashed 默认分块通过",
              run(good, sig_ph))
        check("verify_file：legacy 全量读取通过",
              run(good, sig_legacy, allow_legacy=True))
        check("verify_file：legacy 在 --no-legacy 下被拒绝",
              not run(good, sig_legacy, allow_legacy=False))

        # 篡改一个字节必须失败——否则说明校验形同虚设
        bad = os.path.join(td, "tampered.bin")
        with open(bad, "wb") as fh:
            fh.write(b"Test")
        check("verify_file：内容被篡改 → 拒绝", not run(bad, sig_ph))

        # trusted comment 被改 → global signature 必须失败
        forged = Signature(
            sig_ph.untrusted_comment, sig_ph.key_id, sig_ph.signature,
            "timestamp:1556193335\tfile:EVIL",
            sig_ph.global_signature, sig_ph.is_prehashed,
        )
        check("verify_file：trusted comment 被篡改 → global sig 拒绝",
              not run(good, forged))

        # key id 不匹配必须被拦在哈希之前（快速失败）
        wrong_key = Signature(
            sig_ph.untrusted_comment, b"\x00" * KEYNUM_BYTES, sig_ph.signature,
            sig_ph.trusted_comment, sig_ph.global_signature, sig_ph.is_prehashed,
        )
        check("verify_file：key id 不匹配 → 拒绝", not run(good, wrong_key))

    return ok


def _repo_pubkey_matches_config(pub: PublicKey) -> bool:
    """
    确保脚本内置的 REPO_PUBKEY_B64 没有和 tauri.conf.json 脱节。
    这是防止「脚本里的常量悄悄过期」的回归检查：一旦仓库 pubkey 轮换，
    自检会失败并提示，而不是继续用旧常量给出错误的安全结论。
    找不到 tauri.conf.json 时视为通过（脚本可脱离仓库单独使用）。
    """
    if not os.path.isfile(REPO_TSCONFIG):
        return True
    m = re.search(r'"pubkey"\s*:\s*"([^"]+)"', _read_text(REPO_TSCONFIG))
    if not m:
        return True
    try:
        cfg = PublicKey.from_base64(m.group(1))
    except MinisignError:
        return False
    return cfg.key_id == pub.key_id and cfg.key == pub.key


# ═════════════════════════════════════════════════════════════
# CLI
# ═════════════════════════════════════════════════════════════

def _log(msg: str = "") -> None:
    print(msg)


def _load_repo_pubkey(explicit: str | None) -> tuple[PublicKey, bool]:
    """
    返回 (公钥, 是否来自仓库 tauri.conf.json/内置常量)。
    第二个值用于在结论里说清「验的是哪把公钥」，避免用户传了 --pubkey
    却误以为验的是烧进二进制的那把。
    """
    if explicit:
        # 可以是文件路径，也可以直接是 base64 串
        if os.path.isfile(explicit):
            return PublicKey.from_file(explicit), False
        return PublicKey.from_base64(explicit), False

    # 优先从 tauri.conf.json 读，保证与实际烧进二进制的一致
    if os.path.isfile(REPO_TSCONFIG):
        text = _read_text(REPO_TSCONFIG)
        m = re.search(r'"pubkey"\s*:\s*"([^"]+)"', text)
        if m:
            _log(f"pubkey 来源   : {REPO_TSCONFIG}")
            return PublicKey.from_base64(m.group(1)), True

    _log("pubkey 来源   : 脚本内置常量（未找到 tauri.conf.json）")
    return PublicKey.from_base64(REPO_PUBKEY_B64), True


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(
        description="零依赖离线验证 Tauri/minisign 签名",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="先跑 --selftest 确认 Ed25519 实现正确，再验真实产物。",
    )
    ap.add_argument("file", nargs="?", help="被签名的文件（.exe / .zip / .msi）")
    ap.add_argument("sig", nargs="?", help="对应的 .sig 文件")
    ap.add_argument("--pubkey", help="公钥：文件路径或 base64 串（默认读 tauri.conf.json）")
    ap.add_argument("--selftest", action="store_true", help="用官方测试向量自检后退出")
    ap.add_argument("--inspect-pubkey", metavar="PATH",
                    help="解析并打印一个公钥文件的 key id，用于比对")
    ap.add_argument("--identify-secret", metavar="PATH",
                    help="判断一个文件是否为对应的 minisign 私钥（不解密）")
    ap.add_argument("--no-legacy", action="store_true",
                    help="拒绝 legacy（非 prehashed）签名")
    args = ap.parse_args(argv)

    if args.selftest:
        return 0 if selftest() else 3

    if args.inspect_pubkey:
        try:
            pub = PublicKey.from_file(args.inspect_pubkey)
        except MinisignError as exc:
            _log(f"✗ {exc}")
            return 2
        _log(pub.describe())
        try:
            repo, _ = _load_repo_pubkey(None)
            same = (repo.key_id == pub.key_id and repo.key == pub.key)
            _log("")
            _log("与仓库 pubkey 比对：" + ("✓ 完全一致" if same else "✗ 不一致"))
            if not same:
                _log(f"  仓库 key id : {key_id_hex(repo.key_id)}")
                _log(f"  本文件      : {key_id_hex(pub.key_id)}")
                return 1
        except MinisignError:
            pass
        return 0

    if args.identify_secret:
        try:
            repo, _ = _load_repo_pubkey(args.pubkey)
            return identify_secret(args.identify_secret, repo)
        except (MinisignError, OSError) as exc:
            _log(f"✗ {exc}")
            return 2

    if not args.file or not args.sig:
        ap.error("需要同时给出 <file> 与 <sig>；或改用 --selftest / "
                 "--inspect-pubkey / --identify-secret")

    for p in (args.file, args.sig):
        if not os.path.isfile(p):
            _log(f"✗ 文件不存在：{p}")
            return 2

    try:
        pub, pub_is_repo = _load_repo_pubkey(args.pubkey)
        sig = Signature.from_file(args.sig)
    except MinisignError as exc:
        _log(f"✗ {exc}")
        return 2

    # 用了 --pubkey 时，仓库 pubkey 仍要取出来做对照，才能告诉用户
    # 「你验的这把不是烧进二进制的那把」
    if pub_is_repo:
        repo_key_id = pub.key_id
    else:
        try:
            repo_pk, _ = _load_repo_pubkey(None)
            repo_key_id = repo_pk.key_id
        except MinisignError:
            repo_key_id = PublicKey.from_base64(REPO_PUBKEY_B64).key_id

    _log("")
    _log("公钥：")
    for line in pub.describe().splitlines():
        _log(f"  {line}")
    _log("")
    _log("签名：")
    _log(f"  key id      : {key_id_hex(sig.key_id)}")
    _log(f"  untrusted   : {sig.untrusted_comment}")
    _log("")
    _log(f"验证 {args.file}")

    try:
        verify_file(pub, sig, args.file, allow_legacy=not args.no_legacy)
    except MinisignError as exc:
        _log("")
        _log(f"✗ 验签失败：{exc}")
        return 1
    except OSError as exc:
        _log(f"✗ 读取文件失败：{exc}")
        return 2

    # 结论必须点名「用哪个公钥验的」，否则用户传了 --pubkey 时会误以为
    # 验的是仓库里烧死的那把，从而对错误的对象建立信任。
    _log("")
    _log(f"✓ 验签通过：该产物由 key id {key_id_hex(pub.key_id)} 的私钥签名"
         f"（即上面这把公钥）")
    if not pub_is_repo:
        _log("")
        _log(f"⚠ 注意：本次用的是 --pubkey 指定的公钥，**不是**仓库 tauri.conf.json")
        _log(f"  里烧死的那把（key id {key_id_hex(repo_key_id)}）。")
        _log(f"  要通过自动更新验签，产物必须由仓库 pubkey 对应的私钥签名；")
        _log(f"  请去掉 --pubkey 再验一次以确认。")
    else:
        _log(f"  该公钥与 tauri.conf.json 中烧进二进制的 pubkey 一致 →")
        _log(f"  存量用户的自动更新会接受这个产物。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
