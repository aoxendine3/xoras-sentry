#!/usr/bin/env python3
"""Build Sentry's leak rule pack from a gitleaks config (dev-time only, not shipped).

Usage: python3 tools/port_gitleaks_rules.py <gitleaks-checkout> [tag]
Reads <checkout>/config/gitleaks.toml and writes
packages/core/src/leak_rules/gitleaks-rules.json with provenance (tag, commit,
SHA-256 of the TOML) and the upstream MIT licence. Rule content is copied
unchanged; regex translation happens at load time in re2js.cjs, so the pack can
be diffed against upstream line by line.
"""
import hashlib, json, subprocess, sys, tomllib
from pathlib import Path

src = Path(sys.argv[1])
tag = sys.argv[2] if len(sys.argv) > 2 else "unknown"
toml_path = src / "config" / "gitleaks.toml"
raw = toml_path.read_bytes()
cfg = tomllib.loads(raw.decode("utf-8"))
commit = subprocess.run(["git", "-C", str(src), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
licence = (src / "LICENSE").read_text()

pack = {
    "schema": "xoras.sentry.leak-rules.v1",
    "upstream": {
        "project": "gitleaks",
        "url": "https://github.com/gitleaks/gitleaks",
        "tag": tag,
        "commit": commit,
        "file": "config/gitleaks.toml",
        "sha256": hashlib.sha256(raw).hexdigest(),
        "license": "MIT",
        "licenseText": licence,
    },
    "allowlist": cfg.get("allowlist"),
    "allowlists": cfg.get("allowlists", []),
    "rules": cfg["rules"],
}
out = Path(__file__).resolve().parent.parent / "packages/core/src/leak_rules/gitleaks-rules.json"
out.write_text(json.dumps(pack, indent=1, sort_keys=False, ensure_ascii=False) + "\n")
print(f"wrote {out} ({len(pack['rules'])} rules, sha256 {pack['upstream']['sha256'][:12]})")
