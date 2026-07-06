#!/usr/bin/env python3
"""Upload local pdf/*.pdf to R2 public/ via S3 API. Reads credentials from .env.local."""
import os
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PDF_DIR = ROOT / "pdf"
PREFIX = os.environ.get("R2_PREFIX", "public")


def load_env_local() -> None:
    env_file = ROOT / ".env.local"
    if not env_file.exists():
        return
    for line in env_file.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


def upload_one(client, bucket: str, filename: str) -> tuple[str, bool, str]:
    key = f"{PREFIX}/{filename}"
    path = PDF_DIR / filename
    try:
        client.upload_file(
            str(path),
            bucket,
            key,
            ExtraArgs={"ContentType": "application/pdf"},
        )
        return filename, True, "OK"
    except Exception as exc:
        return filename, False, str(exc)


def env(*names: str) -> str:
    for name in names:
        value = os.environ.get(name, "").strip()
        if value:
            return value
    return ""


def main() -> int:
    load_env_local()

    try:
        import boto3
        from botocore.config import Config
    except ImportError:
        print("Install boto3: pip install boto3", file=sys.stderr)
        return 1

    endpoint = env("R2_ENDPOINT", "S3_API", "CLOUDFLARE_R2_ENDPOINT").rstrip("/")
    access_key = env("ACCESS_KEY_ID_WRITE", "AWS_ACCESS_KEY_ID", "R2_ACCESS_KEY_ID")
    secret_key = env("SECRET_ACCESS_KEY_WRITE", "AWS_SECRET_ACCESS_KEY", "R2_SECRET_ACCESS_KEY")
    bucket = env("R2_BUCKET") or "pesnimk-pdfs"
    parallel = int(os.environ.get("UPLOAD_PARALLEL", "8"))

    missing = []
    if not endpoint:
        missing.append("R2_ENDPOINT (or S3_API)")
    if not access_key:
        missing.append("ACCESS_KEY_ID_WRITE (or AWS_ACCESS_KEY_ID)")
    if not secret_key:
        missing.append("SECRET_ACCESS_KEY_WRITE (or AWS_SECRET_ACCESS_KEY)")
    if missing:
        print(f"Missing in .env.local: {', '.join(missing)}", file=sys.stderr)
        return 1

    if not PDF_DIR.is_dir():
        print(f"Missing {PDF_DIR}", file=sys.stderr)
        return 1

    files = sorted(p.name for p in PDF_DIR.glob("*.pdf"))
    if not files:
        print("No PDFs found in pdf/", file=sys.stderr)
        return 1

    client = boto3.client(
        "s3",
        endpoint_url=endpoint,
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        region_name="auto",
        config=Config(signature_version="s3v4", max_pool_connections=parallel + 2),
    )

    print(f"Uploading {len(files)} PDFs to s3://{bucket}/{PREFIX}/")
    ok = fail = 0
    with ThreadPoolExecutor(max_workers=parallel) as pool:
        futures = [pool.submit(upload_one, client, bucket, f) for f in files]
        for fut in as_completed(futures):
            name, success, msg = fut.result()
            if success:
                ok += 1
                if ok <= 5 or ok % 200 == 0:
                    print(f"OK   {name}")
            else:
                fail += 1
                print(f"FAIL {name}: {msg}", file=sys.stderr)

    print(f"Done: {ok} ok, {fail} failed")
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
