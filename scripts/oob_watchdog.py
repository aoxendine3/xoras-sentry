#!/usr/bin/env python3
"""
XORAS Sentry OOB Watchdog — Hardened Three-Root Autonomous State Manager & IFC Taint-Gate.

Remediation of forensic audit findings:
  - True Fail-Closed Three-Root Layout: refuses missing/corrupt/symlinked policy.json
    (raises MissingKnowledgeError; explicit --init-policy for deliberate bootstrap only).
  - Genuine Cryptographic Dual-Pillar IFC Taint Transition (0xDEAD0000 -> 0xBEAF0000)
    bound in an immutable CertifiedPayload receipt.
  - Closed-World Python AST Gate: constitutional module denylist (blocks os/sys/subprocess/
    builtins/importlib/ctypes/socket/io/pathlib even if policy attempts to allow them),
    relative-import blocking, all-dunder blocking (Name & Attribute), reflection/builtin
    blocking across both Name and Attribute calls, plus AST node/depth DoS bounds.
  - Race-Safe, Traversal-Safe Atomic State Lock (O_CREAT|O_EXCL|O_NOFOLLOW, acquired flag
    guards finally so failed lock attempts NEVER unlink the active holder's lock).
  - Constitutional Non-Destructive Disk Watchdog (AGENTS.md §10.5): NEVER runs
    `docker system prune -af` or `shutil.rmtree(~/.cache)`; inspects and reports read-only.
"""
from __future__ import annotations

import ast
import hashlib
import hmac
import json
import os
import re
import shutil
import sys
import time
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, FrozenSet, List, Optional, Tuple

TAINT_UNVERIFIED = "0xDEAD0000"
TAINT_CERTIFIED = "0xBEAF0000"

DEFAULT_ALLOWED_MODULES: Tuple[str, ...] = ("json", "hashlib", "math", "re", "dataclasses", "typing")
DEFAULT_MAX_SIZE_BYTES = 5 * 1024 * 1024  # 5 MiB default bound
MAX_AST_NODES = 10_000
MAX_AST_DEPTH = 64

# Constitutional module denylist: NEVER permitted even if a policy file tries to allow them.
FORBIDDEN_MODULES: FrozenSet[str] = frozenset({
    "os", "sys", "subprocess", "shutil", "importlib", "builtins", "ctypes",
    "socket", "http", "urllib", "pathlib", "io", "posix", "nt", "signal",
    "multiprocessing", "threading", "pty", "fcntl", "resource", "gc",
    "inspect", "code", "codeop", "pickle", "marshal", "shelve", "tempfile",
    "webbrowser", "runpy", "pkgutil", "zipimport", "sysconfig", "site",
})

# Dangerous builtins/reflection identifiers blocked in BOTH ast.Name and ast.Attribute calls.
FORBIDDEN_CALL_NAMES: FrozenSet[str] = frozenset({
    "eval", "exec", "compile", "open", "globals", "locals", "vars", "dir",
    "getattr", "setattr", "delattr", "hasattr", "type", "object", "super",
    "breakpoint", "input", "memoryview", "bytearray", "__import__",
    "system", "popen", "spawn", "fork", "execv", "execve", "unlink", "rmtree",
})

SAFE_LOCK_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,64}$")


class MissingKnowledgeError(Exception):
    """Raised fail-closed when required knowledge/policy state is missing or untrusted."""


class TaintViolationError(Exception):
    """Raised fail-closed when a payload violates size, SHA-256, or closed-world AST gates."""


class LockContentionError(Exception):
    """Raised fail-closed when an atomic state lock is already held or invalid."""


@dataclass(frozen=True)
class ThreeRoots:
    base: Path
    app: Path
    knowledge: Path
    state: Path

    @classmethod
    def from_base(cls, base_dir: Optional[Path] = None) -> "ThreeRoots":
        b = (base_dir if base_dir is not None else Path(os.environ.get("XORAS_BASE", Path.cwd()))).resolve()
        return cls(base=b, app=b / "app", knowledge=b / "knowledge", state=b / "state")


@dataclass(frozen=True)
class CertifiedPayload:
    taint_state: str
    sha256: str
    policy_sha256: str
    ast_node_count: int
    certified_utc: str
    payload_bytes: bytes


def _open_nofollow_read(path: Path) -> bytes:
    """Reads a regular file without following symlinks (O_NOFOLLOW)."""
    if path.is_symlink():
        raise MissingKnowledgeError(f"FAIL-CLOSED: Refusing symbolic link at {path}")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(path, flags)
    except FileNotFoundError as exc:
        raise MissingKnowledgeError(f"FAIL-CLOSED: Missing required file {path}") from exc
    except OSError as exc:
        raise MissingKnowledgeError(f"FAIL-CLOSED: Unreadable or symlinked file {path}: {exc}") from exc
    try:
        with os.fdopen(fd, "rb") as fh:
            return fh.read()
    except Exception as exc:
        raise MissingKnowledgeError(f"FAIL-CLOSED: Read failed for {path}: {exc}") from exc


def bootstrap_roots(roots: ThreeRoots, *, allow_create_policy: bool = False) -> Path:
    """Creates Three-Root directories. Policy is created ONLY when explicitly requested."""
    for root in (roots.app, roots.knowledge, roots.state):
        if root.is_symlink():
            raise MissingKnowledgeError(f"FAIL-CLOSED: Root {root} is a symbolic link")
        root.mkdir(parents=True, exist_ok=True)

    policy_path = roots.knowledge / "policy.json"
    if not policy_path.exists():
        if not allow_create_policy:
            raise MissingKnowledgeError(
                f"FAIL-CLOSED: {policy_path} does not exist. Pass allow_create_policy=True / --init-policy to bootstrap."
            )
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(policy_path, flags, 0o600)
        try:
            default_policy = {
                "schema": "xoras.sentry.oob_policy.v2",
                "allowed_modules": list(DEFAULT_ALLOWED_MODULES),
                "max_size_bytes": DEFAULT_MAX_SIZE_BYTES,
                "max_ast_nodes": MAX_AST_NODES,
                "max_ast_depth": MAX_AST_DEPTH,
            }
            os.write(fd, (json.dumps(default_policy, indent=2) + "\n").encode("utf-8"))
        finally:
            os.close(fd)
    return policy_path


def load_policy(roots: ThreeRoots) -> Tuple[dict, str]:
    """Fail-closed policy loader: validates JSON schema, types, and constitutional denylist."""
    policy_path = roots.knowledge / "policy.json"
    raw = _open_nofollow_read(policy_path)
    policy_sha = hashlib.sha256(raw).hexdigest()
    try:
        policy = json.loads(raw.decode("utf-8"))
    except Exception as exc:
        raise MissingKnowledgeError(f"FAIL-CLOSED: Corrupt policy JSON at {policy_path}: {exc}") from exc

    if not isinstance(policy, dict):
        raise MissingKnowledgeError("FAIL-CLOSED: policy.json must be a JSON object")
    allowed = policy.get("allowed_modules")
    max_bytes = policy.get("max_size_bytes")
    if not isinstance(allowed, list) or not all(isinstance(m, str) and m for m in allowed):
        raise MissingKnowledgeError("FAIL-CLOSED: policy.json allowed_modules must be a non-empty string list")
    if not isinstance(max_bytes, int) or max_bytes <= 0 or max_bytes > 50 * 1024 * 1024:
        raise MissingKnowledgeError("FAIL-CLOSED: policy.json max_size_bytes out of safe bounds (1..52428800)")

    # Enforce constitutional denylist even against tampered policy files
    forbidden_in_policy = sorted({m.split(".")[0] for m in allowed} & FORBIDDEN_MODULES)
    if forbidden_in_policy:
        raise TaintViolationError(
            f"FAIL-CLOSED: policy.json attempts to allow constitutionally forbidden modules: {forbidden_in_policy}"
        )
    return policy, policy_sha


class ClosedWorldASTVisitor(ast.NodeVisitor):
    """Strict closed-world Python AST gate with depth/node DoS caps and zero dunder/reflection escapes."""

    def __init__(self, allowed_modules: List[str], max_nodes: int = MAX_AST_NODES, max_depth: int = MAX_AST_DEPTH):
        self.allowed_modules = frozenset(allowed_modules) - FORBIDDEN_MODULES
        self.max_nodes = max_nodes
        self.max_depth = max_depth
        self.node_count = 0
        self.depth = 0
        self.violations: List[str] = []

    def visit(self, node: ast.AST) -> None:
        self.node_count += 1
        if self.node_count > self.max_nodes:
            self.violations.append(f"AST node budget exceeded ({self.node_count} > {self.max_nodes})")
            return
        self.depth += 1
        if self.depth > self.max_depth:
            self.violations.append(f"AST depth budget exceeded ({self.depth} > {self.max_depth})")
            self.depth -= 1
            return
        try:
            super().visit(node)
        finally:
            self.depth -= 1

    def visit_Import(self, node: ast.Import) -> None:
        for alias in node.names:
            top = alias.name.split(".")[0]
            if top in FORBIDDEN_MODULES or top not in self.allowed_modules:
                self.violations.append(f"Illegal import: {alias.name}")
        self.generic_visit(node)

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        if node.level and node.level > 0:
            self.violations.append(f"Illegal relative import (level={node.level})")
        elif not node.module:
            self.violations.append("Illegal empty module in ImportFrom")
        else:
            top = node.module.split(".")[0]
            if top in FORBIDDEN_MODULES or top not in self.allowed_modules:
                self.violations.append(f"Illegal import from: {node.module}")
        self.generic_visit(node)

    def visit_Name(self, node: ast.Name) -> None:
        if node.id.startswith("__") and node.id.endswith("__"):
            self.violations.append(f"Illegal dunder identifier: {node.id}")
        elif node.id in FORBIDDEN_CALL_NAMES:
            self.violations.append(f"Illegal restricted identifier: {node.id}")
        self.generic_visit(node)

    def visit_Attribute(self, node: ast.Attribute) -> None:
        if node.attr.startswith("__") and node.attr.endswith("__"):
            self.violations.append(f"Illegal dunder attribute: {node.attr}")
        elif node.attr in FORBIDDEN_CALL_NAMES:
            self.violations.append(f"Illegal restricted attribute: {node.attr}")
        self.generic_visit(node)

    def visit_Call(self, node: ast.Call) -> None:
        if isinstance(node.func, ast.Name) and node.func.id in FORBIDDEN_CALL_NAMES:
            self.violations.append(f"Illegal builtin call: {node.func.id}")
        elif isinstance(node.func, ast.Attribute) and node.func.attr in FORBIDDEN_CALL_NAMES:
            self.violations.append(f"Illegal attribute call: {node.func.attr}")
        self.generic_visit(node)


@contextmanager
def atomic_state_lock(lock_name: str, roots: Optional[ThreeRoots] = None):
    """
    Race-safe, traversal-safe exclusive lock.
    Guarantees a failed acquisition NEVER unlinks another holder's lock file.
    """
    if not isinstance(lock_name, str) or not SAFE_LOCK_NAME_RE.match(lock_name) or lock_name in (".", ".."):
        raise LockContentionError(f"FAIL-CLOSED: Invalid lock name: {lock_name!r}")

    r = roots or ThreeRoots.from_base()
    r.state.mkdir(parents=True, exist_ok=True)
    lock_file = (r.state / f"{lock_name}.lock").resolve()
    if lock_file.parent != r.state.resolve():
        raise LockContentionError(f"FAIL-CLOSED: Lock path escapes STATE_ROOT: {lock_file}")

    acquired = False
    flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(lock_file, flags, 0o600)
        try:
            os.write(fd, f"pid={os.getpid()} utc={time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}\n".encode("utf-8"))
        finally:
            os.close(fd)
        acquired = True
        yield lock_file
    except FileExistsError as exc:
        raise LockContentionError(f"Lock {lock_name} already held. Concurrent mutation blocked.") from exc
    finally:
        if acquired:
            try:
                lock_file.unlink()
            except FileNotFoundError:
                pass


def get_disk_free_gb(path: Path) -> float:
    _total, _used, free = shutil.disk_usage(path)
    return round(free / (1024 ** 3), 3)


def check_disk_health(roots: ThreeRoots, warn_gb: float = 5.0, critical_gb: float = 3.0) -> Dict[str, object]:
    """
    Constitutional Non-Destructive Disk Watchdog (AGENTS.md §10.5).
    Measures free disk space read-only and emits actionable advisory telemetry.
    NEVER runs destructive `docker system prune -af` or `shutil.rmtree(~/.cache)`.
    """
    free_gb = get_disk_free_gb(roots.base)
    if free_gb < critical_gb:
        status = "CRITICAL_LOW_DISK"
        action = "HOLD_LARGE_WRITES_AND_NOTIFY_OPERATOR"
    elif free_gb < warn_gb:
        status = "WARNING_LOW_DISK"
        action = "MONITOR_AND_AVOID_IMAGE_PULLS"
    else:
        status = "HEALTHY"
        action = "NONE"
    return {
        "schema": "xoras.sentry.disk_health.v2",
        "path": str(roots.base),
        "free_gb": free_gb,
        "warn_threshold_gb": warn_gb,
        "critical_threshold_gb": critical_gb,
        "status": status,
        "destructive_purge_executed": False,
        "recommended_action": action,
        "checked_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }


def verify_and_certify_payload(
    raw_payload_bytes: bytes,
    expected_sha256: str,
    roots: Optional[ThreeRoots] = None,
    *,
    incoming_taint: str = TAINT_UNVERIFIED,
) -> CertifiedPayload:
    """Transitions payload from 0xDEAD0000 -> 0xBEAF0000 via fail-closed size, SHA-256, and AST gates."""
    if incoming_taint != TAINT_UNVERIFIED:
        raise TaintViolationError(f"Unexpected incoming taint state: {incoming_taint!r}")
    if not isinstance(raw_payload_bytes, (bytes, bytearray)):
        raise TaintViolationError("Payload must be bytes")
    if not isinstance(expected_sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", expected_sha256):
        raise TaintViolationError("expected_sha256 must be a 64-char lowercase hex SHA-256 digest")

    r = roots or ThreeRoots.from_base()
    policy, policy_sha = load_policy(r)

    if len(raw_payload_bytes) > policy["max_size_bytes"]:
        raise TaintViolationError(
            f"Payload size {len(raw_payload_bytes)} exceeds max_size_bytes {policy['max_size_bytes']}"
        )

    actual_hash = hashlib.sha256(raw_payload_bytes).hexdigest()
    if not hmac.compare_digest(actual_hash, expected_sha256):
        raise TaintViolationError(f"SHA-256 mismatch. Expected {expected_sha256}, got {actual_hash}")

    try:
        tree = ast.parse(raw_payload_bytes)
    except SyntaxError as exc:
        raise TaintViolationError(f"Payload syntax error: {exc}") from exc

    visitor = ClosedWorldASTVisitor(
        allowed_modules=policy["allowed_modules"],
        max_nodes=int(policy.get("max_ast_nodes", MAX_AST_NODES)),
        max_depth=int(policy.get("max_ast_depth", MAX_AST_DEPTH)),
    )
    visitor.visit(tree)
    if visitor.violations:
        raise TaintViolationError(f"AST Gate Violations: {visitor.violations}")

    return CertifiedPayload(
        taint_state=TAINT_CERTIFIED,
        sha256=actual_hash,
        policy_sha256=policy_sha,
        ast_node_count=visitor.node_count,
        certified_utc=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        payload_bytes=bytes(raw_payload_bytes),
    )


def main(argv: Optional[List[str]] = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    roots = ThreeRoots.from_base()
    if "--init-policy" in args:
        p = bootstrap_roots(roots, allow_create_policy=True)
        print(json.dumps({"status": "BOOTSTRAPPED", "policy": str(p)}))
        return 0
    health = check_disk_health(roots)
    print(json.dumps(health, indent=2))
    return 0 if health["status"] != "CRITICAL_LOW_DISK" else 2


if __name__ == "__main__":
    sys.exit(main())
