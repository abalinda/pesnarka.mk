# Македонски народни песни со ноти · Macedonian Folk Songs with Sheet Music
## Live at: https://abalinda.github.io/pesnimk/

A fast, offline-capable, searchable archive of Macedonian folk songs with their
sheet music (ноти). Type in **Cyrillic or Latin** and results filter instantly —
no server, no build step, no dependencies.

## Live site

Once GitHub Pages is enabled, the site is served from `index.html` at the repo root.

## What's here

| Path | Description |
|------|-------------|
| `index.html` | The whole app — search UI with all ~1,350 song titles embedded inline. Fully self-contained. |
| `pdf/` | The sheet-music PDFs, one per song (`NNNN.pdf`). |
| `index.json` | Source list of songs: `{ f: file, t: title (Cyrillic), l: title (Latin) }`. |
| `pdf_list.txt` | List of PDF filenames used by the downloader. |
| `download.sh` | Resumable parallel downloader that fetches the PDFs from the source. |
| `build_html.py` | Regenerates `index.html` from `index.json`, flagging songs whose PDF is missing. |
| `pages/` | Raw source index pages the song list was scraped from. |

## Rebuilding

```bash
# (re)fetch PDFs
bash download.sh

# regenerate index.html from index.json + whatever PDFs are present
python3 build_html.py > index.html
```

`build_html.py` sorts songs by Cyrillic title and marks any song whose PDF is
absent on disk as unavailable (shown as *нема* in the UI).

## Source & attribution

Lyrics and sheet music © [George Goce Mitrevski](https://www.pelister.org),
pelister.org. This repository is a personal, non-commercial archive and search
front-end over that material.
