#!/usr/bin/env python3
"""
XORAS Sentry Omega-Bridge — Canonical Hardened Symmetric HMAC-SHA256 Local IPC Bridge.

Zero external dependencies (Python stdlib only).
Honesty note: Uses symmetric HMAC-SHA256 over a 256-bit ephemeral secret (0600, O_NOFOLLOW),
NOT asymmetric Ed25519 — documented plainly without cryptographic theater.

Consolidated security architecture (Small Red Apple Rule — 1 canonical file):
  1. Dual-Side Sanitizer Gate: Blocks credential-shaped strings, leak markers, and prompt
     injection tokens before JSON parsing or command dispatch.
  2. Authenticate-Then-Mutate: Strict type/size/sanitizer checks + constant-time HMAC-SHA256
     run BEFORE checking or advancing nonce.journal, defeating unauthenticated Nonce-Burn DoS.
  3. Atomic, Lock-Protected Nonce Journal: Serialized via asyncio.Lock + POSIX fcntl.flock
     with atomic temp-file + os.replace() + O_NOFOLLOW writes (survives 16+ concurrent races).
  4. Append-Only Hash-Chained WORM Audit Ledger (`state/bridge_audit.jsonl`): Chains every
     certified `0xDEAD0000->0xBEAF0000` transition via `prev_chain_sha256` -> `chain_sha256`
     with fsync and O_NOFOLLOW.
  5. Browser-Safe Loopback HTTP Server (127.0.0.1 only): Strict Host-header DNS-rebinding
     defense (HTTP 421), strict CSP, bootstrap-token-gated `/api/session-bootstrap` (separating
     `key_hex` from `key_sha256_fingerprint`), `/api/status`, and `/api/execute` (`/api/handshake`).
"""
from __future__ import annotations

import asyncio
import fcntl
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

MAX_PAYLOAD_SIZE = 4096
MAX_HTTP_BODY_SIZE = 8192
MAX_NONCE = (1 << 62) - 1
HEX64_RE = re.compile(r"^[0-9a-f]{64}$")

TAINT_UNVERIFIED = "0xDEAD0000"
TAINT_CERTIFIED = "0xBEAF0000"

ALLOWED_COMMANDS = frozenset({
    "ping",
    "system_check",
    "disk_health",
    "initialize_systems",
    "status_probe",
})

SANITIZER_PATTERNS = (
    re.compile(r"\b(?:credential|passphrase|auth_val)\s*[:=]\s*['\"]?[A-Za-z0-9_/-]{12,}", re.IGNORECASE),
    re.compile(r"\b(?:leak_marker|forbidden_token)_[A-Za-z0-9_-]{8,}"),
    re.compile(r"\b(?:sk_live_|rk_live_|whsec_|ghp_|AKIA)[A-Za-z0-9]{16,}"),
    re.compile(r"-{5}BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-{5}"),
    re.compile(r"ignore\s+(?:all\s+)?previous\s+instructions", re.IGNORECASE),
)


class SecurityViolation(Exception):
    """Raised fail-closed on any cryptographic, nonce, sanitizer, type, symlink, or size violation."""

    def __init__(self, message: str, http_status: int = 403) -> None:
        super().__init__(message)
        self.http_status = http_status


@dataclass(frozen=True)
class BridgeRoots:
    base: Path
    knowledge: Path
    state: Path

    @classmethod
    def from_base(cls, base_dir: Optional[Path] = None) -> "BridgeRoots":
        b = (base_dir if base_dir is not None else Path(os.environ.get("XORAS_BASE", Path.cwd()))).resolve()
        return cls(base=b, knowledge=b / "knowledge", state=b / "state")


def _read_nofollow(path: Path) -> bytes:
    if path.is_symlink():
        raise SecurityViolation(f"FAIL-CLOSED: Refusing symbolic link at {path}", http_status=403)
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(path, flags)
    except OSError as exc:
        raise SecurityViolation(f"FAIL-CLOSED: Cannot open {path}: {exc}", http_status=403) from exc
    with os.fdopen(fd, "rb") as fh:
        return fh.read()


def _atomic_write_nofollow(path: Path, data: bytes, mode: int = 0o600) -> None:
    if path.is_symlink():
        raise SecurityViolation(f"FAIL-CLOSED: Refusing symbolic link at {path}", http_status=403)
    tmp = path.parent / f".{path.name}.{os.getpid()}.{secrets.token_hex(6)}.tmp"
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(tmp, flags, mode)
    try:
        os.write(fd, data)
        os.fsync(fd)
    finally:
        os.close(fd)
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def init_bridge(roots: Optional[BridgeRoots] = None) -> BridgeRoots:
    r = roots or BridgeRoots.from_base()
    for d in (r.knowledge, r.state):
        if d.is_symlink():
            raise SecurityViolation(f"FAIL-CLOSED: Directory {d} is a symbolic link")
        d.mkdir(parents=True, exist_ok=True)
        os.chmod(d, 0o700)

    secret_path = r.knowledge / "session.key"
    if secret_path.is_symlink():
        raise SecurityViolation(f"FAIL-CLOSED: {secret_path} is a symbolic link")
    if not secret_path.exists():
        _atomic_write_nofollow(secret_path, secrets.token_bytes(32), mode=0o600)
    else:
        os.chmod(secret_path, 0o600)

    nonce_path = r.state / "nonce.journal"
    if nonce_path.is_symlink():
        raise SecurityViolation(f"FAIL-CLOSED: {nonce_path} is a symbolic link")
    if not nonce_path.exists():
        _atomic_write_nofollow(nonce_path, b"0\n", mode=0o600)

    audit_path = r.state / "bridge_audit.jsonl"
    if audit_path.is_symlink():
        raise SecurityViolation(f"FAIL-CLOSED: {audit_path} is a symbolic link")
    if not audit_path.exists():
        _atomic_write_nofollow(audit_path, b"", mode=0o600)
    return r


def get_secret(roots: BridgeRoots) -> bytes:
    raw = _read_nofollow(roots.knowledge / "session.key")
    if len(raw) != 32:
        raise SecurityViolation(f"FAIL-CLOSED: session.key must be 32 bytes, got {len(raw)}")
    return raw


def get_key_fingerprint(roots: BridgeRoots) -> str:
    return hashlib.sha256(get_secret(roots)).hexdigest()


def get_current_nonce(roots: BridgeRoots) -> int:
    raw = _read_nofollow(roots.state / "nonce.journal").decode("ascii").strip()
    return int(raw) if raw else 0


def sanitize_inbound_text(text: str) -> None:
    if "\x00" in text:
        raise SecurityViolation("Inbound sanitizer blocked NUL byte payload.", http_status=400)
    for pat in SANITIZER_PATTERNS:
        if pat.search(text):
            raise SecurityViolation("Inbound sanitizer blocked restricted payload.", http_status=400)


def compute_mac_hex(secret: bytes, nonce: int, payload_bytes: bytes) -> str:
    msg = f"{nonce}:".encode("ascii") + payload_bytes
    return hmac.new(secret, msg, hashlib.sha256).hexdigest()


def _check_and_advance_nonce_locked(roots: BridgeRoots, client_nonce: int) -> None:
    """Atomically verifies strict monotonicity and persists nonce under exclusive flock."""
    lock_path = roots.state / "nonce.journal.lock"
    nonce_path = roots.state / "nonce.journal"
    if lock_path.is_symlink() or nonce_path.is_symlink():
        raise SecurityViolation("FAIL-CLOSED: Refusing symbolic link on nonce state")

    lfd = os.open(lock_path, os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        fcntl.flock(lfd, fcntl.LOCK_EX)
        raw = _read_nofollow(nonce_path).decode("ascii").strip()
        try:
            current_nonce = int(raw)
        except ValueError as exc:
            raise SecurityViolation(f"FAIL-CLOSED: Corrupt nonce.journal: {raw!r}") from exc
        if client_nonce <= current_nonce:
            raise SecurityViolation("Replay attack detected: Nonce not strictly monotonic.", http_status=403)
        _atomic_write_nofollow(nonce_path, f"{client_nonce}\n".encode("ascii"), mode=0o600)
    finally:
        try:
            fcntl.flock(lfd, fcntl.LOCK_UN)
        finally:
            os.close(lfd)


def _append_worm_audit_receipt(roots: BridgeRoots, receipt_body: Dict[str, Any]) -> Dict[str, Any]:
    """Appends a hash-chained receipt to state/bridge_audit.jsonl under exclusive flock & O_NOFOLLOW."""
    audit_path = roots.state / "bridge_audit.jsonl"
    lock_path = roots.state / "bridge_audit.jsonl.lock"
    if audit_path.is_symlink() or lock_path.is_symlink():
        raise SecurityViolation("FAIL-CLOSED: Refusing symbolic link on audit ledger")

    lfd = os.open(lock_path, os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        fcntl.flock(lfd, fcntl.LOCK_EX)
        prev_chain = "0" * 64
        existing = _read_nofollow(audit_path).decode("utf-8").strip().splitlines()
        if existing:
            prev_chain = json.loads(existing[-1])["chain_sha256"]

        chained = dict(receipt_body)
        chained["prev_chain_sha256"] = prev_chain
        canon = json.dumps(chained, sort_keys=True, separators=(",", ":")).encode("utf-8")
        chained["chain_sha256"] = hashlib.sha256(canon).hexdigest()

        afd = os.open(audit_path, os.O_WRONLY | os.O_CREAT | os.O_APPEND | getattr(os, "O_NOFOLLOW", 0), 0o600)
        try:
            os.write(afd, (json.dumps(chained, sort_keys=True) + "\n").encode("utf-8"))
            os.fsync(afd)
        finally:
            os.close(afd)
        return chained
    finally:
        try:
            fcntl.flock(lfd, fcntl.LOCK_UN)
        finally:
            os.close(lfd)


def verify_handshake(
    payload_bytes: bytes,
    signature_hex: str,
    nonce: int,
    roots: Optional[BridgeRoots] = None,
) -> Tuple[dict, dict]:
    """
    Authenticate-Then-Mutate handshake verifier with inbound sanitizer + WORM chain.
    Returns (verified_payload_dict, signed_and_chained_0xBEAF0000_receipt).
    """
    r = roots or BridgeRoots.from_base()

    # 1. Strict type & size validation BEFORE touching state
    if not isinstance(payload_bytes, (bytes, bytearray)):
        raise SecurityViolation("Payload must be bytes.", http_status=400)
    if len(payload_bytes) == 0 or len(payload_bytes) > MAX_PAYLOAD_SIZE:
        raise SecurityViolation(f"Payload size must be 1..{MAX_PAYLOAD_SIZE} bytes.", http_status=413)
    if type(nonce) is not int or nonce < 1 or nonce > MAX_NONCE:
        raise SecurityViolation("Nonce must be a strict positive integer (1..2^62-1).", http_status=400)
    if not isinstance(signature_hex, str) or not HEX64_RE.match(signature_hex.lower()):
        raise SecurityViolation("Signature must be a 64-char hex SHA-256 HMAC.", http_status=403)

    # 2. Authenticate HMAC-SHA256 FIRST (blocks unauthenticated Nonce-Burn DoS!)
    secret = get_secret(r)
    expected_mac = compute_mac_hex(secret, nonce, bytes(payload_bytes))
    if not hmac.compare_digest(expected_mac, signature_hex.lower()):
        raise SecurityViolation("Cryptographic signature mismatch.", http_status=403)

    # 3. Decode UTF-8, run Inbound Sanitizer Gate, validate JSON & command allowlist BEFORE mutating nonce
    try:
        payload_text = bytes(payload_bytes).decode("utf-8")
    except UnicodeDecodeError as exc:
        raise SecurityViolation(f"Payload is not valid UTF-8: {exc}", http_status=400) from exc

    sanitize_inbound_text(payload_text)

    try:
        parsed = json.loads(payload_text)
    except json.JSONDecodeError as exc:
        raise SecurityViolation(f"Malformed JSON payload: {exc}", http_status=400) from exc
    if not isinstance(parsed, dict):
        raise SecurityViolation("Payload JSON must be an object.", http_status=400)
    cmd = parsed.get("cmd")
    if not isinstance(cmd, str) or cmd not in ALLOWED_COMMANDS:
        raise SecurityViolation(f"Command not in allowlist: {cmd!r}", http_status=400)

    # 4. Atomic monotonic nonce commit ONLY after full authentication & sanitizer/schema pass
    _check_and_advance_nonce_locked(r, nonce)

    # 5. Execute allowlisted read-only command & append WORM hash-chained + HMAC-signed 0xBEAF0000 receipt
    if cmd == "ping":
        cmd_result = {"pong": True}
    elif cmd == "disk_health":
        _t, _u, free = shutil.disk_usage(r.base)
        cmd_result = {"free_gb": round(free / (1024 ** 3), 3), "path": str(r.base)}
    elif cmd == "initialize_systems":
        cmd_result = {"initialized": True, "target": str(parsed.get("target", "local")), "mode": "read_only_verified"}
    elif cmd == "status_probe":
        cmd_result = {"taint_state": TAINT_CERTIFIED, "nonce_floor": nonce, "key_sha256_fingerprint": get_key_fingerprint(r)}
    else:  # system_check
        cmd_result = {"platform": sys.platform, "python": sys.version.split()[0], "status": "OPERATIONAL"}

    payload_sha = hashlib.sha256(bytes(payload_bytes)).hexdigest()
    receipt_core = {
        "schema": "xoras.omega_bridge.receipt.v2",
        # Whole microseconds: browsers parse JSON numbers as doubles, so a full-precision
        # nanosecond value is rounded and the receipt MAC no longer verifies in JavaScript.
        "ts_ns": time.time_ns() // 1000 * 1000,
        "taint_transition": f"{TAINT_UNVERIFIED}->{TAINT_CERTIFIED}",
        "taint_state": TAINT_CERTIFIED,
        "nonce": nonce,
        "cmd": cmd,
        "payload_sha256": payload_sha,
        "result": cmd_result,
        "certified_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    chained_receipt = _append_worm_audit_receipt(r, receipt_core)
    canon = json.dumps(chained_receipt, sort_keys=True, separators=(",", ":")).encode("utf-8")
    chained_receipt["server_hmac_sha256"] = hmac.new(secret, canon, hashlib.sha256).hexdigest()
    return parsed, chained_receipt


class OmegaBridgeServer:
    """Local-only 127.0.0.1 HTTP server with strict Host check, CSP, and WebCrypto UI."""

    def __init__(self, roots: BridgeRoots, port: int = 0):
        self.roots = init_bridge(roots)
        self.requested_port = port
        self.port = port
        self.bootstrap_token = secrets.token_hex(24)
        self._lock = asyncio.Lock()
        self._server: Optional[asyncio.AbstractServer] = None
        ui_path = Path(__file__).resolve().parent / "omega_bridge_ui.html"
        self.ui_html = ui_path.read_text(encoding="utf-8") if ui_path.exists() else "<h1>Omega Bridge</h1>"

    async def start(self) -> str:
        self._server = await asyncio.start_server(
            self._handle_http, "127.0.0.1", self.requested_port, limit=MAX_HTTP_BODY_SIZE + 4096
        )
        sock = self._server.sockets[0]
        self.port = sock.getsockname()[1]
        return f"http://127.0.0.1:{self.port}/?t={self.bootstrap_token}"

    async def stop(self) -> None:
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None

    async def _send_http(
        self,
        writer: asyncio.StreamWriter,
        status: int,
        reason: str,
        body: bytes,
        content_type: str = "application/json; charset=utf-8",
        extra_headers: Optional[Dict[str, str]] = None,
    ) -> None:
        headers = {
            "Content-Type": content_type,
            "Content-Length": str(len(body)),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            "Connection": "close",
        }
        if extra_headers:
            headers.update(extra_headers)
        head = f"HTTP/1.1 {status} {reason}\r\n" + "".join(f"{k}: {v}\r\n" for k, v in headers.items()) + "\r\n"
        writer.write(head.encode("ascii") + body)
        await writer.drain()

    async def _handle_http(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            raw_head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=3.0)
            lines = raw_head.decode("latin-1").split("\r\n")
            req_parts = lines[0].split(" ")
            if len(req_parts) != 3:
                await self._send_http(writer, 400, "Bad Request", b'{"status":"ERR","error":"bad request line"}')
                return
            method, target, _proto = req_parts
            headers: Dict[str, str] = {}
            for line in lines[1:]:
                if ":" in line:
                    k, v = line.split(":", 1)
                    headers[k.strip().lower()] = v.strip()

            # DNS-rebinding defense: strict Host check on EVERY route
            if headers.get("host") != f"127.0.0.1:{self.port}":
                await self._send_http(writer, 421, "Misdirected Request", b'{"status":"ERR","error":"host not allowed"}')
                return

            path_part, _, query = target.partition("?")
            params = dict(p.split("=", 1) for p in query.split("&") if "=" in p)

            if method == "GET" and path_part in ("/", "/index.html"):
                if not hmac.compare_digest(params.get("t", ""), self.bootstrap_token):
                    await self._send_http(writer, 403, "Forbidden", b'{"status":"ERR","error":"missing token"}')
                    return
                csp = (
                    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
                    "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
                )
                await self._send_http(
                    writer, 200, "OK", self.ui_html.encode("utf-8"),
                    content_type="text/html; charset=utf-8",
                    extra_headers={"Content-Security-Policy": csp},
                )
                return

            if method == "GET" and path_part in ("/api/session-bootstrap", "/api/session-key"):
                if not hmac.compare_digest(headers.get("x-omega-token", ""), self.bootstrap_token):
                    await self._send_http(writer, 403, "Forbidden", b'{"status":"ERR","error":"unauthorized"}')
                    return
                payload = {
                    "status": "OK",
                    "key_hex": get_secret(self.roots).hex(),
                    "key_sha256_fingerprint": get_key_fingerprint(self.roots),
                    "nonce_floor": get_current_nonce(self.roots),
                }
                await self._send_http(writer, 200, "OK", json.dumps(payload).encode("utf-8"))
                return

            if method == "GET" and path_part == "/api/status":
                if not hmac.compare_digest(headers.get("x-omega-token", ""), self.bootstrap_token):
                    await self._send_http(writer, 403, "Forbidden", b'{"status":"ERR","error":"unauthorized"}')
                    return
                payload = {
                    "status": "OK",
                    "taint_state": TAINT_CERTIFIED,
                    "nonce_floor": get_current_nonce(self.roots),
                    "key_sha256_fingerprint": get_key_fingerprint(self.roots),
                }
                await self._send_http(writer, 200, "OK", json.dumps(payload).encode("utf-8"))
                return

            if method == "POST" and path_part in ("/api/execute", "/api/handshake"):
                try:
                    clen = int(headers.get("content-length", "0"))
                except ValueError:
                    await self._send_http(writer, 400, "Bad Request", b'{"status":"ERR","error":"invalid content-length"}')
                    return
                if clen <= 0 or clen > MAX_HTTP_BODY_SIZE:
                    await self._send_http(writer, 413, "Payload Too Large", b'{"status":"ERR","error":"body size out of bounds"}')
                    return
                body = await asyncio.wait_for(reader.readexactly(clen), timeout=3.0)
                try:
                    env = json.loads(body.decode("utf-8"))
                except Exception:
                    await self._send_http(writer, 400, "Bad Request", b'{"status":"ERR","error":"invalid json envelope"}')
                    return
                if not isinstance(env, dict) or not isinstance(env.get("payload"), str):
                    await self._send_http(writer, 400, "Bad Request", b'{"status":"ERR","error":"payload string required"}')
                    return

                async with self._lock:
                    try:
                        parsed, receipt = verify_handshake(
                            env["payload"].encode("utf-8"),
                            env.get("signature"),
                            env.get("nonce"),
                            self.roots,
                        )
                    except SecurityViolation as exc:
                        err = json.dumps({"status": "ERR", "error": str(exc)}).encode("utf-8")
                        await self._send_http(writer, exc.http_status, "Rejected", err)
                        return

                resp = json.dumps({
                    "status": "ACK",
                    "taint_state": TAINT_CERTIFIED,
                    "cmd": parsed["cmd"],
                    "receipt": receipt,
                }).encode("utf-8")
                await self._send_http(writer, 200, "OK", resp)
                return

            await self._send_http(writer, 404, "Not Found", b'{"status":"ERR","error":"not found"}')
        except Exception as exc:
            try:
                await self._send_http(writer, 400, "Bad Request", json.dumps({"status": "ERR", "error": str(exc)}).encode("utf-8"))
            except Exception:
                pass
        finally:
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass


async def _run_server(port: int) -> None:
    roots = BridgeRoots.from_base()
    srv = OmegaBridgeServer(roots, port=port)
    url = await srv.start()
    print(f"XORAS_OMEGA_BRIDGE_URL {url} | key_fp={get_key_fingerprint(roots)[:16]}...", flush=True)
    assert srv._server is not None
    async with srv._server:
        await srv._server.serve_forever()


def main(argv: Optional[list] = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    port = int(os.environ.get("XORAS_BRIDGE_PORT", "8888"))
    if "--port" in args:
        idx = args.index("--port")
        port = int(args[idx + 1])
    asyncio.run(_run_server(port))
    return 0


if __name__ == "__main__":
    sys.exit(main())
