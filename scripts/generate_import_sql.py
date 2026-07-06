#!/usr/bin/env python3
"""Generate SQL to import index.json songs as approved rows into D1."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INDEX = ROOT / "index.json"
OUT = ROOT / "worker" / "import_songs.sql"


def esc(s: str) -> str:
    return s.replace("'", "''")


def main() -> None:
    songs = json.loads(INDEX.read_text(encoding="utf-8"))
    lines = [
        "-- Auto-generated from index.json; run with:",
        "--   wrangler d1 execute pesnimk-songs --remote --file=import_songs.sql",
        "-- Note: no explicit transaction — D1's remote execute API disallows",
        "-- BEGIN/COMMIT (it wraps each file execution atomically already).",
        "DELETE FROM songs WHERE status = 'approved';",
    ]

    for s in songs:
        f = esc(s["f"])
        t = esc(s["t"])
        lat = s.get("l") or ""
        lat_sql = f"'{esc(lat)}'" if lat else "NULL"
        lines.append(
            "INSERT INTO songs (filename, title_cyr, title_lat, status, pending_key, contact) "
            f"VALUES ('{f}', '{t}', {lat_sql}, 'approved', NULL, NULL);"
        )

    OUT.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"wrote {OUT} ({len(songs)} songs)")


if __name__ == "__main__":
    main()
