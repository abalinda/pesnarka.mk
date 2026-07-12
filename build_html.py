#!/usr/bin/env python3
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CONFIG_PATH = ROOT / "site.config.json"

def load_config():
    cfg = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    pdf_base = cfg.get("pdfBaseUrl", "pdf/").rstrip("/") + "/"
    api_base = cfg.get("apiBaseUrl", "").rstrip("/")
    turnstile_site_key = cfg.get("turnstileSiteKey", "")
    return pdf_base, api_base, turnstile_site_key

pdf_base, api_base, turnstile_site_key = load_config()

songs = json.load(open(ROOT / "index.json", encoding="utf-8"))
# m=1 comes from the API (songs.missing_pdf in D1) — the DB is the only source
# of truth so local and CI builds produce identical pages.
missing = sum(1 for s in songs if s.get("m"))

songs.sort(key=lambda e: e["t"].lower())
data = json.dumps(songs, ensure_ascii=False, separators=(",", ":"))
print("missing pdfs flagged:", missing)

HTML = r"""<!DOCTYPE html>
<html lang="mk">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Македонски народни песни со ноти — пребарување</title>
<link rel="icon" href="favicon.ico" sizes="32x32">
<link rel="icon" href="favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="apple-touch-icon-180.png">
<style>
  :root{
    --bg:#faf8f4; --card:#ffffff; --ink:#1d2433; --muted:#7a8395;
    --line:#e7e3da; --accent:#c4332b; --accent2:#d8a008; --hover:#fbf3ef;
  }
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--ink);
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
    line-height:1.45;}
  header{padding:26px 20px 14px;text-align:center;border-bottom:3px solid var(--accent);
    background:linear-gradient(#fff,#fdfbf7);}
  h1{margin:0 0 4px;font-size:24px;font-weight:700;}
  .sub{color:var(--muted);font-size:13px;}
  .toplinks{margin-top:10px;font-size:13px;}
  .toplinks a{color:var(--accent);font-weight:600;text-decoration:none;}
  .toplinks a:hover{text-decoration:underline;}
  .wrap{max-width:880px;margin:0 auto;padding:0 16px 60px;}
  .searchbar{position:sticky;top:0;z-index:5;background:var(--bg);padding:16px 0 10px;}
  .ipt{display:flex;gap:8px;align-items:center;background:var(--card);border:2px solid var(--line);
    border-radius:12px;padding:10px 14px;box-shadow:0 2px 10px rgba(0,0,0,.04);}
  .ipt:focus-within{border-color:var(--accent2);}
  .ipt svg{flex:0 0 auto;opacity:.5}
  #q{flex:1;border:0;outline:0;font-size:18px;background:transparent;color:var(--ink);}
  #clear{border:0;background:transparent;font-size:20px;color:var(--muted);cursor:pointer;display:none;padding:0 4px;}
  .meta{display:flex;justify-content:space-between;align-items:center;font-size:13px;color:var(--muted);margin:6px 2px 2px;}
  .hint{font-size:12.5px;color:var(--muted);margin:2px 2px 0;}
  ul#list{list-style:none;margin:10px 0 0;padding:0;}
  li.row{display:flex;align-items:center;gap:12px;background:var(--card);border:1px solid var(--line);
    border-radius:10px;padding:10px 14px;margin-bottom:8px;transition:background .12s,border-color .12s;}
  li.row:hover{background:var(--hover);border-color:#e0cfc0;}
  .num{flex:0 0 auto;font-variant-numeric:tabular-nums;color:var(--muted);font-size:12px;min-width:42px;}
  .txt{flex:1;min-width:0;}
  .cyr{font-size:16.5px;font-weight:600;}
  .songlink{color:inherit;text-decoration:none;}
  .songlink:hover{text-decoration:underline;}
  .lat{font-size:12.5px;color:var(--muted);margin-top:1px;}
  li.samplehdr{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;
    color:var(--muted);font-size:12.5px;padding:2px 2px 8px;}
  li.samplehdr a{color:var(--accent);font-weight:600;text-decoration:none;}
  li.samplehdr a:hover{text-decoration:underline;}
  .cyr mark,.lat mark{background:#ffe9a8;color:inherit;border-radius:3px;padding:0 1px;}
  a.open{flex:0 0 auto;text-decoration:none;font-size:13px;font-weight:600;color:#fff;background:var(--accent);
    padding:7px 12px;border-radius:8px;white-space:nowrap;}
  a.open:hover{background:#a82a23;}
  .open.na{background:#eee;color:#aab;cursor:default;font-weight:500;}
  .empty{text-align:center;color:var(--muted);padding:50px 10px;font-size:15px;}
  footer{text-align:center;color:var(--muted);font-size:11.5px;padding:24px 10px 0;}
  footer a{color:var(--muted);}
  @media(max-width:520px){.num{display:none}.cyr{font-size:15px}h1{font-size:19px}}
</style>
<script src="auth.js"></script>
</head>
<body>
<header>
  <img src="pesnarka-mark.svg" alt="" width="44" height="39" style="display:block;margin:0 auto 8px;">
  <h1>Македонски народни песни со ноти</h1>
  <div class="sub">Macedonian folk songs with sheet music · <span id="total"></span> songs</div>
  <div class="toplinks"><a href="add.html">Додади песна / Add a song</a> · <a href="leaderboard.html">Топ приложници / Leaderboard</a></div>
  <div class="toplinks" style="margin-top:8px"><span id="authbox"></span></div>
</header>
<div class="wrap">
  <div class="searchbar">
    <div class="ipt">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
      <input id="q" type="search" autocomplete="off" autofocus
        placeholder="Пребарувај на кирилица или латиница…  /  Search in Cyrillic or Latin…">
      <button id="clear" title="Clear">×</button>
    </div>
    <div class="meta"><span id="count"></span><span class="hint">Try: <i>jovano</i> · <i>Јовано</i> · <i>ovcar</i> · <i>oro</i></span></div>
  </div>
  <ul id="list"></ul>
  <div id="empty" class="empty" hidden>Нема резултати · No matches</div>
</div>
<footer>
  Lyrics &amp; sheet music © <a href="https://www.pelister.org" target="_blank" rel="noopener">George Goce Mitrevski</a>, pelister.org.
  Sheet music hosted on Cloudflare R2. Search works offline in both scripts.
</footer>

<script>
const SONGS = __DATA__;
const PDFDIR = "__PDFDIR__";

const CMAP = {'а':'a','б':'b','в':'v','г':'g','д':'d','ѓ':'g','е':'e','ж':'z','з':'z','ѕ':'z',
'и':'i','ј':'j','к':'k','л':'l','љ':'l','м':'m','н':'n','њ':'n','о':'o','п':'p','р':'r',
'с':'s','т':'t','ќ':'k','у':'u','ф':'f','х':'h','ц':'c','ч':'c','џ':'z','ш':'s','ѐ':'e','ѝ':'i'};
function canon(s){
  s = (s||"").toLowerCase();
  let o = "";
  for(const ch of s) o += (CMAP[ch] !== undefined ? CMAP[ch] : ch);
  o = o.normalize("NFKD").replace(/[̀-ͯ]/g,"");
  o = o.replace(/dzh/g,"z").replace(/dz/g,"z").replace(/dj/g,"z")
       .replace(/zh/g,"z").replace(/sh/g,"s").replace(/ch/g,"c")
       .replace(/gj/g,"g").replace(/kj/g,"k").replace(/lj/g,"l").replace(/nj/g,"n");
  return o.replace(/[^a-z0-9]/g,"");
}

SONGS.forEach(s => { s.k = canon(s.t) + " " + canon(s.l); });

const listEl  = document.getElementById("list");
const countEl = document.getElementById("count");
const emptyEl = document.getElementById("empty");
const qEl     = document.getElementById("q");
const clearEl = document.getElementById("clear");
document.getElementById("total").textContent = SONGS.length;

function esc(t){return t.replace(/[&<>]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]));}
function hi(text, raw){
  const t = esc(text);
  if(!raw) return t;
  try{
    const re = new RegExp("("+raw.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+")","ig");
    return t.replace(re,"<mark>$1</mark>");
  }catch(e){ return t; }
}

function rowHtml(s, i, raw){
  return `<li class="row">
       <span class="num">${i+1}</span>
       <div class="txt">
         <div class="cyr">${s.i ? `<a class="songlink" href="song.html?id=${s.i}">${hi(s.t,raw)}</a>` : hi(s.t,raw)}</div>
         <div class="lat">${hi(s.l,raw)}</div>
       </div>
       ${s.m ? '<span class="open na" title="PDF not available">нема</span>' : s.i ? `<a class="open" href="song.html?id=${s.i}">Ноти</a>` : `<a class="open" href="${PDFDIR}${s.f}" target="_blank" rel="noopener">Ноти ↗</a>`}
     </li>`;
}

function render(rows, raw){
  if(!rows.length){ listEl.innerHTML=""; emptyEl.hidden=false; return; }
  emptyEl.hidden=true;
  listEl.innerHTML = rows.map((s,i)=>rowHtml(s,i,raw)).join("");
}

// Empty-query view: a tiny random sample instead of all ~1350 rows, so first
// paint stays cheap. Typing filters the full in-memory corpus as before.
const SAMPLE = [...SONGS].sort(() => 0.5 - Math.random()).slice(0, 7);
let showAll = false;

function renderSamples(){
  emptyEl.hidden = true;
  const hdr = `<li class="samplehdr"><span>Примери · Examples</span>`
    + `<a href="#" id="showall">Прикажи ги сите ${SONGS.length} песни / Show all ${SONGS.length}</a></li>`;
  listEl.innerHTML = hdr + SAMPLE.map((s,i)=>rowHtml(s,i,"")).join("");
  document.getElementById("showall").addEventListener("click", e => {
    e.preventDefault(); showAll = true; countEl.textContent = SONGS.length + " songs"; render(SONGS, "");
  });
}

function run(){
  const raw = qEl.value.trim();
  clearEl.style.display = raw ? "block" : "none";
  const key = canon(raw);
  if(!key){
    countEl.textContent = SONGS.length + " songs";
    if(showAll) render(SONGS, ""); else renderSamples();
    return;
  }
  showAll = false;               // typing resets; clearing the box returns to the sample
  const terms = key.split(/\s+/).filter(Boolean);
  const rows = SONGS.filter(s => terms.every(t => s.k.includes(t)));
  countEl.textContent = rows.length + " of " + SONGS.length;
  render(rows, raw);
}

qEl.addEventListener("input", run);
clearEl.addEventListener("click", ()=>{ qEl.value=""; run(); qEl.focus(); });
qEl.addEventListener("keydown", e=>{ if(e.key==="Escape"){ qEl.value=""; run(); }});
run();
</script>
</body>
</html>
"""

out = HTML.replace("__DATA__", data).replace("__PDFDIR__", pdf_base.replace("\\", "\\\\").replace('"', '\\"'))
(ROOT / "index.html").write_text(out, encoding="utf-8")
print("wrote index.html  (", len(out), "bytes,", len(songs), "songs )")
print("pdf base:", pdf_base)

add_tpl = (ROOT / "add.html.template").read_text(encoding="utf-8")
add_out = add_tpl.replace("__API_BASE__", api_base).replace("__TURNSTILE_SITE_KEY__", turnstile_site_key)
(ROOT / "add.html").write_text(add_out, encoding="utf-8")
print("wrote add.html")

song_tpl = (ROOT / "song.html.template").read_text(encoding="utf-8")
song_out = song_tpl.replace("__PDFDIR__", pdf_base.replace("\\", "\\\\").replace('"', '\\"'))
(ROOT / "song.html").write_text(song_out, encoding="utf-8")
print("wrote song.html")
