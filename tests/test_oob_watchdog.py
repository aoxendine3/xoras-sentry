#!/usr/bin/env python3
"""
Forensic Red-Team Proof + Hardened Adversarial Regression Suite for Xoras Sentry OOB Watchdog.

Part 1 proves 7 concrete exploits against the archived raw submission
(`scratch/pasted_oob_watchdog_submission.py`) WITHOUT invoking its destructive cleanup.
Part 2 proves 100% of those vectors + symlink/traversal/DoS/non-destructive disk invariants
pass on the hardened `workspaces/xoras-sentry/scripts/oob_watchdog.py`.
"""
import hashlib
import importlib.util
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
# The archived raw submissions are private and live outside this repo. Set
# XORAS_SSOT_ROOT to point at them; their proofs are skipped when absent.
SSOT_ROOT = Path(os.environ.get("XORAS_SSOT_ROOT") or Path.home() / "Desktop" / "SSOT_Agentic_Brain")
RAW_SUBMISSION = SSOT_ROOT / "scratch" / "pasted_oob_watchdog_submission.py"
HARDENED_PATH = REPO / "scripts" / "oob_watchdog.py"


def load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


@unittest.skipUnless(RAW_SUBMISSION.is_file(), "archived raw submission is private and not in this repo")
class TestForensicExploitProofsOnRawSubmission(unittest.TestCase):
    """Empirically proves all 7 defects in the raw pasted script so zero claims are guessed."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="xoras-raw-proof-"))
        os.environ["XORAS_BASE"] = str(self.tmp)
        self.raw = load_module("raw_oob_watchdog", RAW_SUBMISSION)
        self.raw.init_roots()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)
        sys.modules.pop("raw_oob_watchdog", None)

    def test_raw_exploits_all_reproduce(self):
        # Exploit 1: `os` is in default allowed_modules -> os.system passes AST gate!
        p1 = b"import os\nos.system('id')\n"
        self.assertEqual(self.raw.verify_and_certify_payload(p1, sha(p1)), p1)

        # Exploit 2: __import__ bypasses both Import and Call visitors!
        p2 = b"m = __import__('subprocess')\n"
        self.assertEqual(self.raw.verify_and_certify_payload(p2, sha(p2)), p2)

        # Exploit 3: getattr bypasses dunder attribute check!
        p3 = b"c = getattr((), '_' + '_class_' + '_')\n"
        self.assertEqual(self.raw.verify_and_certify_payload(p3, sha(p3)), p3)

        # Exploit 4: relative import (`from . import evil`) has node.module=None -> bypassed!
        p4 = b"from . import evil\n"
        self.assertEqual(self.raw.verify_and_certify_payload(p4, sha(p4)), p4)

        # Exploit 5: sys.modules['builtins'].eval(...) -> ast.Attribute call bypasses ast.Name check!
        p5 = b"import sys\nsys.modules['builtins'].eval('1+1')\n"
        self.assertEqual(self.raw.verify_and_certify_payload(p5, sha(p5)), p5)

        # Exploit 6: Lock-clobbering bug — failed second acquisition deletes the first holder's lock!
        lock_path = self.tmp / "state" / "race.lock"
        with self.raw.atomic_state_lock("race"):
            self.assertTrue(lock_path.exists())
            with self.assertRaises(Exception):
                with self.raw.atomic_state_lock("race"):
                    pass
            # BUG PROVEN: holder's lock was DELETED by the rejected contender's finally block!
            self.assertFalse(lock_path.exists(), "Raw submission clobbered active holder's lock")

        # Exploit 7: Fail-open init_roots silently creates policy when missing (MissingKnowledgeError never raised)
        (self.tmp / "knowledge" / "policy.json").unlink()
        self.raw.init_roots()
        self.assertTrue((self.tmp / "knowledge" / "policy.json").exists())


class TestHardenedOOBWatchdog(unittest.TestCase):
    """Proves the hardened Watchdog blocks every exploit and satisfies all 7th-Layer invariants."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="xoras-hardened-oob-"))
        self.mod = load_module("hardened_oob_watchdog", HARDENED_PATH)
        self.roots = self.mod.ThreeRoots.from_base(self.tmp)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)
        sys.modules.pop("hardened_oob_watchdog", None)

    def test_fail_closed_missing_and_symlinked_policy(self):
        with self.assertRaises(self.mod.MissingKnowledgeError):
            self.mod.bootstrap_roots(self.roots, allow_create_policy=False)
        with self.assertRaises(self.mod.MissingKnowledgeError):
            self.mod.load_policy(self.roots)

        # Symlinked policy.json must fail closed
        self.roots.knowledge.mkdir(parents=True, exist_ok=True)
        (self.roots.knowledge / "policy.json").symlink_to("/etc/hosts")
        with self.assertRaises(self.mod.MissingKnowledgeError):
            self.mod.load_policy(self.roots)

    def test_policy_denylist_cannot_be_weakened_to_allow_os_or_sys(self):
        self.mod.bootstrap_roots(self.roots, allow_create_policy=True)
        (self.roots.knowledge / "policy.json").write_text(
            json.dumps({"allowed_modules": ["os", "json"], "max_size_bytes": 1024}), encoding="utf-8"
        )
        with self.assertRaises(self.mod.TaintViolationError):
            self.mod.load_policy(self.roots)

    def test_happy_path_transitions_taint_to_certified_receipt(self):
        self.mod.bootstrap_roots(self.roots, allow_create_policy=True)
        code = b"import json\nimport hashlib\nx = hashlib.sha256(b'ok').hexdigest()\n"
        cert = self.mod.verify_and_certify_payload(code, sha(code), self.roots)
        self.assertEqual(cert.taint_state, self.mod.TAINT_CERTIFIED)
        self.assertEqual(cert.sha256, sha(code))
        self.assertEqual(len(cert.policy_sha256), 64)
        self.assertGreater(cert.ast_node_count, 0)
        self.assertEqual(cert.payload_bytes, code)

    def test_blocks_all_adversarial_ast_and_hash_bypasses(self):
        self.mod.bootstrap_roots(self.roots, allow_create_policy=True)
        hostile_vectors = [
            ("os_system", b"import os\nos.system('id')\n"),
            ("dunder_import", b"m = __import__('subprocess')\n"),
            ("getattr_escape", b"c = getattr((), '_' + '_class_' + '_')\n"),
            ("relative_import", b"from . import evil\n"),
            ("sys_modules_eval", b"import sys\nsys.modules['builtins'].eval('1+1')\n"),
            ("eval_call", b"import json\neval('1+1')\n"),
            ("dunder_attr", b"x = ().__class__.__bases__[0]\n"),
            ("breakpoint_call", b"breakpoint()\n"),
            ("attr_system_call", b"import json\njson.system('id')\n"),
            ("ast_depth_bomb", (b"[" * 70) + b"1" + (b"]" * 70)),
        ]
        for name, payload in hostile_vectors:
            with self.subTest(vector=name):
                with self.assertRaises(self.mod.TaintViolationError):
                    self.mod.verify_and_certify_payload(payload, sha(payload), self.roots)

        # Hash mismatch & invalid hex & size bound
        ok = b"import json\nx = 1\n"
        with self.assertRaises(self.mod.TaintViolationError):
            self.mod.verify_and_certify_payload(ok, "0" * 64, self.roots)
        with self.assertRaises(self.mod.TaintViolationError):
            self.mod.verify_and_certify_payload(ok, "not-a-hash", self.roots)

    def test_atomic_lock_preserves_holder_lock_and_blocks_traversal(self):
        self.mod.bootstrap_roots(self.roots, allow_create_policy=True)
        lock_file = self.roots.state / "tx_1.lock"
        with self.mod.atomic_state_lock("tx_1", self.roots):
            self.assertTrue(lock_file.exists())
            with self.assertRaises(self.mod.LockContentionError):
                with self.mod.atomic_state_lock("tx_1", self.roots):
                    pass
            # FIXED: Active holder's lock MUST still exist after rejected contender!
            self.assertTrue(lock_file.exists(), "Holder lock must remain intact on contention")
        # Cleanly released after holder exits
        self.assertFalse(lock_file.exists())

        # Path traversal lock names blocked
        for bad_name in ("../escape", "a/b", "..", "", "bad name!"):
            with self.subTest(lock_name=bad_name):
                with self.assertRaises(self.mod.LockContentionError):
                    with self.mod.atomic_state_lock(bad_name, self.roots):
                        pass

    def test_disk_watchdog_is_strictly_non_destructive(self):
        self.mod.bootstrap_roots(self.roots, allow_create_policy=True)
        health = self.mod.check_disk_health(self.roots, warn_gb=1e6, critical_gb=1e5)
        self.assertEqual(health["status"], "CRITICAL_LOW_DISK")
        self.assertIs(health["destructive_purge_executed"], False)
        self.assertEqual(health["recommended_action"], "HOLD_LARGE_WRITES_AND_NOTIFY_OPERATOR")


if __name__ == "__main__":
    unittest.main(verbosity=2)
