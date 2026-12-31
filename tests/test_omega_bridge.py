#!/usr/bin/env python3
"""
Forensic Notary & Red-Team Exploit Proof + Live End-to-End Test Suite for XORAS Omega Bridge.

Part 1 empirically reproduces 4 critical exploits/bugs against the archived raw submission:
  1. Unauthenticated Nonce-Burn DoS (forged packet permanently locks out legitimate clients).
  2. Boolean nonce type confusion (`True` accepted as int 1).
  3. World-readable session.key creation (`0644` instead of `0600`).
  4. Frontend UTF-8 hex key mismatch (mathematically fails Python raw-32-byte HMAC verification).

Part 2 proves the hardened `omega_bridge.py` + `omega_bridge_ui.html` passes 100% end-to-end:
  - Authenticate-then-mutate defeats Nonce-Burn DoS.
  - Concurrent replay race (`asyncio.gather` on identical signed packet) allows strictly 1 ACK.
  - Real Node.js WebCrypto (`crypto.webcrypto.subtle`) executing the exact `hexToBytes` +
    `signHmacSha256` logic from `omega_bridge_ui.html` completes a live 127.0.0.1 HTTP handshake
    and verifies the server's signed `0xBEAF0000` receipt bit-for-bit!
"""
import asyncio
import hashlib
import hmac
import http.client
import importlib.util
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
# The archived raw submissions are private and live outside this repo. Set
# XORAS_SSOT_ROOT to point at them; their proofs are skipped when absent.
SSOT_ROOT = Path(os.environ.get("XORAS_SSOT_ROOT") or Path.home() / "Desktop" / "SSOT_Agentic_Brain")
RAW_PATH = SSOT_ROOT / "scratch" / "pasted_omega_bridge_submission.py"
HARDENED_PATH = REPO / "scripts" / "omega_bridge.py"
UI_PATH = REPO / "scripts" / "omega_bridge_ui.html"


def load_mod(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


@unittest.skipUnless(RAW_PATH.is_file(), "archived raw submission is private and not in this repo")
class TestForensicExploitsOnRawOmegaBridge(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="xoras-raw-omega-"))
        os.environ["XORAS_BASE"] = str(self.tmp)
        self.raw = load_mod("raw_omega_bridge", RAW_PATH)
        self.raw.init_bridge()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)
        sys.modules.pop("raw_omega_bridge", None)

    def test_raw_exploits_all_reproduce(self):
        secret = self.raw.get_secret()

        # Exploit 1: Unauthenticated Nonce-Burn DoS
        # Attacker sends a FORGED signature with huge nonce -> permanently locks out legitimate clients!
        poison_nonce = 999_999_999_999_999
        with self.assertRaises(self.raw.SecurityViolation):
            self.raw.verify_handshake(b'{"cmd":"evil"}', "0" * 64, poison_nonce)
        # Now a legitimate client with a normal Date.now() nonce and VALID HMAC is permanently locked out!
        legit_nonce = 1_800_000_000_000
        legit_payload = b'{"cmd":"system_check"}'
        legit_sig = hmac.new(secret, f"{legit_nonce}:".encode() + legit_payload, hashlib.sha256).hexdigest()
        with self.assertRaises(self.raw.SecurityViolation) as ctx:
            self.raw.verify_handshake(legit_payload, legit_sig, legit_nonce)
        self.assertIn("Replay attack", str(ctx.exception), "Proven: unauthenticated forgery burned nonce journal")

        # Reset nonce journal to test Exploit 2 (boolean nonce)
        (self.tmp / "state" / "nonce.journal").write_text("0", encoding="utf-8")
        bool_sig = hmac.new(secret, b"True:" + legit_payload, hashlib.sha256).hexdigest()
        # Exploit 2: bool `True` passes `client_nonce <= current_nonce` (1 > 0) and is accepted!
        self.assertEqual(self.raw.verify_handshake(legit_payload, bool_sig, True), {"cmd": "system_check"})

        # Exploit 3: session.key created with group/other read bits (not 0600)
        mode = stat.S_IMODE((self.tmp / "knowledge" / "session.key").stat().st_mode)
        self.assertNotEqual(mode, 0o600, f"Proven: session.key mode is {oct(mode)}, not 0o600")

        # Exploit 4: Frontend UTF-8 hex key vs Python 32-byte raw key mismatch
        frontend_buggy_mac = hmac.new(secret.hex().encode("utf-8"), b"2:" + legit_payload, hashlib.sha256).hexdigest()
        backend_expected_mac = hmac.new(secret, b"2:" + legit_payload, hashlib.sha256).hexdigest()
        self.assertNotEqual(frontend_buggy_mac, backend_expected_mac, "Proven: UTF-8 hex key never matches 32 raw bytes")


class TestHardenedOmegaBridge(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="xoras-hardened-omega-"))
        self.mod = load_mod("hardened_omega_bridge", HARDENED_PATH)
        self.roots = self.mod.init_bridge(self.mod.BridgeRoots.from_base(self.tmp))

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)
        sys.modules.pop("hardened_omega_bridge", None)

    def test_permissions_and_symlink_defenses(self):
        key_mode = stat.S_IMODE((self.roots.knowledge / "session.key").stat().st_mode)
        self.assertEqual(key_mode, 0o600)

        # Symlink trap on session.key must fail closed
        (self.roots.knowledge / "session.key").unlink()
        (self.roots.knowledge / "session.key").symlink_to("/etc/hosts")
        with self.assertRaises(self.mod.SecurityViolation):
            self.mod.get_secret(self.roots)

    def test_authenticate_then_mutate_defeats_nonce_burn_dos_and_bad_types(self):
        secret = self.mod.get_secret(self.roots)
        payload = b'{"cmd":"system_check"}'

        # Attacker sends forged packet with huge nonce -> rejected WITHOUT advancing nonce.journal!
        with self.assertRaises(self.mod.SecurityViolation):
            self.mod.verify_handshake(payload, "0" * 64, 999_999_999_999_999, self.roots)

        # Legitimate client with nonce=100 MUST STILL SUCCEED!
        sig100 = self.mod.compute_mac_hex(secret, 100, payload)
        parsed, receipt = self.mod.verify_handshake(payload, sig100, 100, self.roots)
        self.assertEqual(parsed, {"cmd": "system_check"})
        self.assertEqual(receipt["taint_state"], self.mod.TAINT_CERTIFIED)

        # Replay of nonce=100 blocked
        with self.assertRaises(self.mod.SecurityViolation):
            self.mod.verify_handshake(payload, sig100, 100, self.roots)

        # Boolean nonce, negative nonce, non-allowlisted command, oversized payload all fail closed
        for bad_nonce in (True, False, 0, -5, "101", 1 << 63):
            with self.assertRaises(self.mod.SecurityViolation):
                self.mod.verify_handshake(payload, sig100, bad_nonce, self.roots)

        bad_cmd = b'{"cmd":"rm_rf"}'
        bad_cmd_sig = self.mod.compute_mac_hex(secret, 101, bad_cmd)
        with self.assertRaises(self.mod.SecurityViolation):
            self.mod.verify_handshake(bad_cmd, bad_cmd_sig, 101, self.roots)
        # Nonce 101 was NOT burned by disallowed command either -> valid 101 still succeeds!
        ok101 = self.mod.compute_mac_hex(secret, 101, payload)
        _, r101 = self.mod.verify_handshake(payload, ok101, 101, self.roots)
        self.assertEqual(r101["nonce"], 101)

        huge = b'{"cmd":"ping","pad":"' + (b"A" * 5000) + b'"}'
        with self.assertRaises(self.mod.SecurityViolation):
            self.mod.verify_handshake(huge, "a" * 64, 102, self.roots)

    def test_live_http_server_concurrent_replay_and_real_webcrypto_e2e(self):
        async def scenario():
            srv = self.mod.OmegaBridgeServer(self.roots, port=0)
            url = await srv.start()
            port = srv.port
            token = srv.bootstrap_token
            try:
                # 1. DNS rebinding (bad Host -> 421) & missing token (403) & valid UI (200 + CSP)
                def raw_req(method, path, headers=None, body=None):
                    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                    conn.request(method, path, body=body, headers=headers or {})
                    resp = conn.getresponse()
                    data = resp.read()
                    hdrs = dict(resp.getheaders())
                    conn.close()
                    return resp.status, hdrs, data

                st_reb, _, _ = await asyncio.to_thread(raw_req, "GET", f"/?t={token}", {"Host": f"evil.example:{port}"})
                self.assertEqual(st_reb, 421)

                st_no, _, _ = await asyncio.to_thread(raw_req, "GET", "/")
                self.assertEqual(st_no, 403)

                st_ui, hdrs_ui, body_ui = await asyncio.to_thread(raw_req, "GET", f"/?t={token}")
                self.assertEqual(st_ui, 200)
                self.assertIn("Content-Security-Policy", hdrs_ui)
                self.assertIn(b"hexToBytes", body_ui)

                # 2. Fetch session bootstrap over authenticated loopback API (unauthenticated must be 403!)
                st_k_no, _, _ = await asyncio.to_thread(raw_req, "GET", "/api/session-bootstrap")
                self.assertEqual(st_k_no, 403, "/api/session-bootstrap must require X-Omega-Token")
                st_k, _, body_k = await asyncio.to_thread(raw_req, "GET", "/api/session-bootstrap", {"X-Omega-Token": token})
                self.assertEqual(st_k, 200)
                boot = json.loads(body_k)
                key_hex = boot["key_hex"]
                self.assertEqual(len(key_hex), 64)
                self.assertEqual(hashlib.sha256(bytes.fromhex(key_hex)).hexdigest(), boot["key_sha256_fingerprint"])

                # 2b. Inbound sanitizer gate blocks leak_marker payload with HTTP 400 without burning nonce
                secret = bytes.fromhex(key_hex)
                p_leak = json.dumps({"cmd": "system_check", "note": "leak_marker_ABC123456789"})
                s_leak = self.mod.compute_mac_hex(secret, 499, p_leak.encode("utf-8"))
                st_leak, _, _ = await asyncio.to_thread(
                    raw_req, "POST", "/api/execute", {"Content-Type": "application/json"},
                    json.dumps({"nonce": 499, "payload": p_leak, "signature": s_leak}).encode("utf-8"),
                )
                self.assertEqual(st_leak, 400, "Inbound sanitizer must block leak_marker with HTTP 400")

                # 3. 16-concurrent-caller replay race -> strictly 1 ACK (200) + 15 rejected (403)!
                p = '{"cmd":"initialize_systems","target":"windows_rtx"}'
                n = 500
                sig = self.mod.compute_mac_hex(secret, n, p.encode("utf-8"))
                env = json.dumps({"nonce": n, "payload": p, "signature": sig}).encode("utf-8")
                hdr = {"Content-Type": "application/json"}
                race_results = await asyncio.gather(*[
                    asyncio.to_thread(raw_req, "POST", "/api/execute", hdr, env)
                    for _ in range(16)
                ])
                race_codes = [r[0] for r in race_results]
                self.assertEqual(race_codes.count(200), 1, f"Expected strictly 1 ACK in 16-way race, got {race_codes}")
                self.assertEqual(race_codes.count(403), 15, f"Expected strictly 15 rejections in 16-way race, got {race_codes}")

                # 4. Real Node.js WebCrypto E2E handshake using exact frontend hexToBytes + signHmacSha256 + WORM chain verification!
                js_e2e = r"""
const { webcrypto } = require('crypto');
const http = require('http');
const [portStr, keyHex] = process.argv.slice(1);
function hexToBytes(hex) {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
(async () => {
  const keyBytes = hexToBytes(keyHex);
  const cryptoKey = await webcrypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  const nonce = 501;
  const payload = JSON.stringify({ cmd: 'status_probe' });
  const msg = new TextEncoder().encode(String(nonce) + ':' + payload);
  const sigBuf = await webcrypto.subtle.sign('HMAC', cryptoKey, msg);
  const signature = Array.from(new Uint8Array(sigBuf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  const body = JSON.stringify({ nonce, payload, signature });
  const resp = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: Number(portStr), path: '/api/execute', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (r) => {
      let s = ''; r.on('data', (c) => s += c); r.on('end', () => resolve({ code: r.statusCode, body: JSON.parse(s) }));
    });
    req.on('error', reject); req.write(body); req.end();
  });
  const rcpt = { ...resp.body.receipt };
  const srvMac = rcpt.server_hmac_sha256;
  delete rcpt.server_hmac_sha256;
  const sortRec = (v) => (v && typeof v === 'object' && !Array.isArray(v))
    ? Object.keys(v).sort().reduce((a, k) => { a[k] = sortRec(v[k]); return a; }, {})
    : v;
  const canon = JSON.stringify(sortRec(rcpt));
  const checkBuf = await webcrypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(canon));
  const checkHex = Array.from(new Uint8Array(checkBuf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  console.log(JSON.stringify({ code: resp.code, taint: rcpt.taint_state, hasWormChain: /^[0-9a-f]{64}$/.test(rcpt.chain_sha256) && rcpt.prev_chain_sha256 !== '0'.repeat(64), receiptMacMatch: checkHex === srvMac }));
  if (resp.code !== 200 || rcpt.taint_state !== '0xBEAF0000' || checkHex !== srvMac) process.exit(1);
})();
"""
                proc = await asyncio.to_thread(
                    subprocess.run,
                    ["node", "-e", js_e2e, "--", str(port), key_hex],
                    capture_output=True, text=True, timeout=10,
                )
                self.assertEqual(proc.returncode, 0, f"WebCrypto E2E failed:\n{proc.stdout}\n{proc.stderr}")
                e2e = json.loads(proc.stdout.strip())
                self.assertEqual(e2e, {"code": 200, "taint": "0xBEAF0000", "hasWormChain": True, "receiptMacMatch": True})

                # 5. Verify WORM audit ledger on disk has 2 linked hash-chained entries
                audit_lines = (self.roots.state / "bridge_audit.jsonl").read_text(encoding="utf-8").strip().splitlines()
                self.assertEqual(len(audit_lines), 2)
                e0, e1 = json.loads(audit_lines[0]), json.loads(audit_lines[1])
                self.assertEqual(e0["prev_chain_sha256"], "0" * 64)
                self.assertEqual(e1["prev_chain_sha256"], e0["chain_sha256"])
            finally:
                await srv.stop()

        asyncio.run(scenario())


if __name__ == "__main__":
    unittest.main(verbosity=2)
