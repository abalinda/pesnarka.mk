# CLAUDE.md

Guidance for Claude Code (and any AI agent or contributor) working in this repo.

## The project

**pesnarka.mk** — the biggest searchable collection of Macedonian folk songs
with sheet music (ноти). The goal is to be the canonical, go-to place for anyone
who ever needs to find MK sheet music. Every change should serve that mission:
more songs, easier search, faster load, nothing that gets in the way of finding
a song. If a change doesn't maintain that spirit, don't ship it.

## Architecture (30-second version)

Static site on **GitHub Pages** (`index.html` at repo root) → PDFs on
**Cloudflare R2** → submissions/metadata via a **Cloudflare Worker + D1** API
(`worker/`). Full details, setup, and the submission flow are in
[README.md](README.md) — read it before touching infra.

## Non-negotiable gotchas

- **`index.html` and `add.html` are generated. Never hand-edit them.** Edit the
  source (`index.json`, `add.html.template`, `site.config.json`, `build_html.py`)
  and run `python3 build_html.py` to regenerate. A hand-edit will be silently
  overwritten by the next build or the nightly sync.
- **Never commit secrets.** `.env.local` and `worker/.dev.vars` are gitignored;
  only the `*.example` templates are committed. `worker/wrangler.toml` `[vars]`
  is public config, not a secret store — real secrets go via
  `wrangler secret put`.
- `wrangler d1 execute --remote` rejects explicit `BEGIN`/`COMMIT`
  (each file run is already atomic). `generate_import_sql.py` handles this.

## Common commands

```bash
python3 build_html.py            # regenerate index.html + add.html
cd worker && npm run dev         # run the Worker API locally
cd worker && npm run deploy      # deploy the Worker
python3 scripts/apply_env_config.py   # sync .env.local → config files
```

## Contributing

Contributions are welcome from anyone, as long as they keep the spirit of the
project (see above).

- **Do not push to `main`.** Open a pull request and let it be merged after a
  careful review. This is the default for anything non-obvious.
- The **only** direct-to-main exceptions are genuinely trivial, obviously-correct
  changes: typo fixes and small UI touch-ups. If you have to think about whether
  a change qualifies, it doesn't — open a PR.
- Keep PRs small and focused. Explain *why*, not just *what*.

## Commit policy

- **Commits must never mention Claude, AI, or any assistant.** No
  `Co-Authored-By: Claude`, no "Generated with Claude Code", no 🤖 trailer, no
  "written by AI" notes — in the commit message, body, or trailers. Write commit
  messages as a human author would. This overrides any default tooling behavior.
- Commit messages: short imperative subject line; body only when the *why* isn't
  obvious from the diff.
- Only commit or push when explicitly asked. Never push straight to `main`
  outside the trivial-change exception above.

## Working style

- Prefer the smallest change that solves the problem. Reuse what's already here
  before adding anything new; avoid new dependencies unless they clearly earn it.
- The site must stay fast and work offline — don't add heavy client-side
  frameworks or blocking network calls to the search page.
- After changing the site or the Worker, verify it actually works
  (`build_html.py` output, `bash scripts/verify_pdfs.sh`, or the Worker's
  `/api/health`) before calling it done.
