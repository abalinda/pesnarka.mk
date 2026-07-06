#!/usr/bin/env python3
"""Apply non-secret values from .env.local into site.config.json and worker/wrangler.toml."""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def load_env_local() -> dict[str, str]:
    env_file = ROOT / ".env.local"
    if not env_file.exists():
        raise SystemExit(".env.local not found")
    out: dict[str, str] = {}
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        out[key.strip()] = value.strip().strip('"').strip("'")
    return out


def main() -> None:
    env = load_env_local()
    public_base = env.get("R2_PUBLIC_BASE_URL", "").rstrip("/") + "/"
    origin = env.get("GITHUB_PAGES_ORIGIN", "").rstrip("/")
    worker_url = env.get("WORKER_URL", "").rstrip("/")
    allowed_origins = env.get("ALLOWED_ORIGINS", "").strip()

    if public_base != "/":
        site = json.loads((ROOT / "site.config.json").read_text(encoding="utf-8"))
        site["pdfBaseUrl"] = public_base
        if worker_url:
            site["apiBaseUrl"] = worker_url
        (ROOT / "site.config.json").write_text(
            json.dumps(site, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        print("updated site.config.json")

        toml = (ROOT / "worker" / "wrangler.toml").read_text(encoding="utf-8")
        toml = re.sub(
            r'PDF_PUBLIC_BASE = ".*?"',
            f'PDF_PUBLIC_BASE = "{public_base}"',
            toml,
        )
        origins = allowed_origins or (
            f"{origin},http://localhost:8787,http://127.0.0.1:8787" if origin else ""
        )
        if origins:
            toml = re.sub(
                r'ALLOWED_ORIGINS = ".*?"',
                f'ALLOWED_ORIGINS = "{origins}"',
                toml,
            )
        (ROOT / "worker" / "wrangler.toml").write_text(toml, encoding="utf-8")
        print("updated worker/wrangler.toml")
    else:
        print("R2_PUBLIC_BASE_URL not set in .env.local — skip config sync")


if __name__ == "__main__":
    main()
