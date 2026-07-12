export interface Env {
  BUCKET: R2Bucket;
  DB: D1Database;
  PDF_PUBLIC_BASE: string;
  ALLOWED_ORIGINS: string;
  TURNSTILE_SECRET_KEY: string;
  ADMIN_SECRET: string;
  ADMIN_EMAILS: string;
  GITHUB_REPO: string;
  GITHUB_SYNC_TOKEN?: string; // secret; when unset, approve skips the sync dispatch
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  OAUTH_REDIRECT_BASE: string;
}

const MAX_PDF_BYTES = 15 * 1024 * 1024; // 15 MB
const MAX_COMMENT_LEN = 2000;
const COMMENTS_PER_HOUR = 10;
const SESSION_MAX_AGE = 90 * 24 * 3600; // 90 days in seconds

type SongRow = {
  id: number;
  filename: string;
  title_cyr: string;
  title_lat: string | null;
  status: string;
  pending_key: string | null;
  contact: string | null;
  submitted_at: string;
  reviewed_at: string | null;
};

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}

function parseList(raw: string): string[] {
  return raw
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
}

function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  if (!origin || !allowed.includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Admin-Secret",
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Max-Age": "86400",
  };
}

function withCors(response: Response, origin: string | null, allowed: string[]): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(corsHeaders(origin, allowed))) headers.set(k, v);
  return new Response(response.body, { status: response.status, headers });
}

// Admin = valid X-Admin-Secret (break-glass/scripting) OR a session whose
// user is flagged is_admin (set from ADMIN_EMAILS at login).
async function isAdminRequest(request: Request, env: Env, session?: Session | null): Promise<boolean> {
  const secret = request.headers.get("X-Admin-Secret");
  if (secret && secret === env.ADMIN_SECRET) return true;
  const s = session === undefined ? await getSession(request, env) : session;
  return !!s?.is_admin;
}

async function requireAdmin(request: Request, env: Env): Promise<Response | null> {
  return (await isAdminRequest(request, env)) ? null : json({ error: "Unauthorized" }, 401);
}

// ---- Auth / session helpers -------------------------------------------------

function parseCookies(request: Request): Record<string, string> {
  const out: Record<string, string> = {};
  const header = request.headers.get("Cookie");
  if (!header) return out;
  for (const part of header.split("; ")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    out[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return out;
}

async function sha256hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function newToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sessionCookie(token: string, maxAge: number): string {
  return `session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

type Session = { user_id: number; name: string; avatar_url: string | null; is_admin: number };

async function getSession(request: Request, env: Env): Promise<Session | null> {
  const token = parseCookies(request).session;
  if (!token) return null;
  const hash = await sha256hex(token);
  const row = await env.DB.prepare(
    `SELECT s.user_id, u.name, u.avatar_url, u.is_admin
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > datetime('now')`
  )
    .bind(hash)
    .first<Session>();
  // ponytail: opportunistic GC on ~1% of authed calls; a cron would be tidier but this is free
  if (Math.random() < 0.01) {
    await env.DB.prepare(`DELETE FROM sessions WHERE expires_at < datetime('now')`).run();
  }
  return row ?? null;
}

// base64url JWT payload → object. TextDecoder (not bare atob) so UTF-8 names (Cyrillic) survive.
function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const seg = jwt.split(".")[1] ?? "";
  let b64 = seg.replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4;
  if (pad) b64 += "=".repeat(4 - pad);
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

function badgesFor(uploads: number, comments: number): string[] {
  const b: string[] = [];
  if (uploads >= 1) b.push("first_upload");
  if (uploads >= 10) b.push("contributor");
  if (uploads >= 50) b.push("archivist");
  if (comments >= 10) b.push("commenter");
  return b;
}

async function verifyTurnstile(token: string, env: Env, remoteIp?: string | null): Promise<boolean> {
  const body: Record<string, string> = {
    secret: env.TURNSTILE_SECRET_KEY,
    response: token,
  };
  if (remoteIp) body.remoteip = remoteIp;

  const resp = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = (await resp.json()) as { success?: boolean };
  return !!result.success;
}

function sanitizeFilename(name: string): string | null {
  const base = name.trim().toLowerCase();
  if (!/^[0-9a-z._-]+\.pdf$/.test(base)) return null;
  if (base.includes("..") || base.includes("/")) return null;
  return base;
}

async function readPdfHeader(file: File): Promise<boolean> {
  const slice = file.slice(0, 4);
  const buf = await slice.arrayBuffer();
  const bytes = new Uint8Array(buf);
  return bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
}

async function nextNumericFilename(db: D1Database): Promise<string> {
  const row = await db
    .prepare(
      `SELECT MAX(CAST(REPLACE(LOWER(filename), '.pdf', '') AS INTEGER)) AS max_num
       FROM songs WHERE filename GLOB '[0-9]*.pdf'`
    )
    .first<{ max_num: number | null }>();
  const next = (row?.max_num ?? 0) + 1;
  return `${String(next).padStart(4, "0")}.pdf`;
}

async function handleSongsJson(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT id, filename, title_cyr, title_lat, missing_pdf
     FROM songs
     WHERE status = 'approved'
     ORDER BY title_cyr COLLATE NOCASE`
  ).all<{ id: number; filename: string; title_cyr: string; title_lat: string | null; missing_pdf: number }>();

  const songs = (results ?? []).map((r) => ({
    i: r.id,
    f: r.filename,
    t: r.title_cyr,
    l: r.title_lat ?? "",
    ...(r.missing_pdf ? { m: 1 } : {}),
  }));

  return json(songs, 200, {
    "Cache-Control": "public, max-age=300",
  });
}

async function handleSubmit(request: Request, env: Env): Promise<Response> {
  const contentType = request.headers.get("Content-Type") ?? "";
  if (!contentType.includes("multipart/form-data")) {
    return json({ error: "Expected multipart/form-data" }, 400);
  }

  const session = await getSession(request, env);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Invalid form data" }, 400);
  }

  const turnstileToken = String(form.get("cf-turnstile-response") ?? "");
  if (!turnstileToken) return json({ error: "Missing Turnstile token" }, 400);

  const remoteIp = request.headers.get("CF-Connecting-IP");
  const turnstileOk = await verifyTurnstile(turnstileToken, env, remoteIp);
  if (!turnstileOk) return json({ error: "Turnstile verification failed" }, 403);

  const titleCyr = String(form.get("title_cyr") ?? "").trim();
  const titleLat = String(form.get("title_lat") ?? "").trim();
  const contact = String(form.get("contact") ?? "").trim();
  const pdfEntry = form.get("pdf");
  if (!titleCyr || titleCyr.length > 300) {
    return json({ error: "Cyrillic title is required (max 300 chars)" }, 400);
  }
  if (titleLat.length > 300) return json({ error: "Latin title too long" }, 400);
  if (contact.length > 200) return json({ error: "Contact too long" }, 400);
  if (typeof pdfEntry === "string" || !pdfEntry) return json({ error: "PDF file is required" }, 400);
  const pdf = pdfEntry as File;
  if (pdf.size === 0 || pdf.size > MAX_PDF_BYTES) {
    return json({ error: `PDF must be between 1 byte and ${MAX_PDF_BYTES} bytes` }, 400);
  }

  const isPdf = await readPdfHeader(pdf);
  if (!isPdf) return json({ error: "File is not a valid PDF" }, 400);

  const uuid = crypto.randomUUID();
  const pendingKey = `pending/${uuid}.pdf`;
  const provisionalFilename = `${uuid}.pdf`;

  await env.BUCKET.put(pendingKey, pdf.stream(), {
    httpMetadata: { contentType: "application/pdf" },
  });

  try {
    await env.DB.prepare(
      `INSERT INTO songs (filename, title_cyr, title_lat, status, pending_key, contact, uploader_id)
       VALUES (?, ?, ?, 'pending', ?, ?, ?)`
    )
      .bind(provisionalFilename, titleCyr, titleLat || null, pendingKey, contact || null, session?.user_id ?? null)
      .run();
  } catch (err) {
    await env.BUCKET.delete(pendingKey);
    throw err;
  }

  return json({ ok: true, message: "Submission received and pending review." }, 201);
}

// ---- OAuth ------------------------------------------------------------------

async function handleAuthLogin(_request: Request, env: Env): Promise<Response> {
  const state = crypto.randomUUID();
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: `${env.OAUTH_REDIRECT_BASE}/api/auth/callback`,
    response_type: "code",
    scope: "openid email profile",
    state,
  });
  return new Response(null, {
    status: 302,
    headers: {
      Location: `https://accounts.google.com/o/oauth2/v2/auth?${params}`,
      "Set-Cookie": `oauth_state=${state}; HttpOnly; Secure; SameSite=Lax; Path=/api/auth; Max-Age=600`,
    },
  });
}

async function handleAuthCallback(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const stateCookie = parseCookies(request).oauth_state;
  if (!code || !state || !stateCookie || state !== stateCookie) {
    return json({ error: "Invalid OAuth state" }, 403);
  }

  const tokenResp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: `${env.OAUTH_REDIRECT_BASE}/api/auth/callback`,
      grant_type: "authorization_code",
    }),
  });
  if (!tokenResp.ok) return json({ error: "Token exchange failed" }, 502);
  const tokens = (await tokenResp.json()) as { id_token?: string };
  if (!tokens.id_token) return json({ error: "No id_token from Google" }, 502);

  // ponytail: id_token from Google's own token endpoint over TLS; skip JWKS signature verification
  const claims = decodeJwtPayload(tokens.id_token);
  const sub = String(claims.sub ?? "");
  const name = String(claims.name ?? claims.email ?? "Anonymous");
  const picture = claims.picture ? String(claims.picture) : null;
  if (!sub) return json({ error: "Malformed id_token" }, 502);

  const email = String(claims.email ?? "").toLowerCase();
  const isAdmin =
    claims.email_verified === true && parseList(env.ADMIN_EMAILS).map((e) => e.toLowerCase()).includes(email)
      ? 1
      : 0;

  await env.DB.prepare(
    `INSERT INTO users (google_sub, name, avatar_url, is_admin) VALUES (?, ?, ?, ?)
     ON CONFLICT(google_sub) DO UPDATE SET name = excluded.name, avatar_url = excluded.avatar_url, is_admin = excluded.is_admin`
  )
    .bind(sub, name, picture, isAdmin)
    .run();
  const user = await env.DB.prepare(`SELECT id FROM users WHERE google_sub = ?`).bind(sub).first<{ id: number }>();
  if (!user) return json({ error: "User upsert failed" }, 500);

  const token = newToken();
  await env.DB.prepare(
    `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', '+90 days'))`
  )
    .bind(await sha256hex(token), user.id)
    .run();

  const headers = new Headers({ Location: "/" });
  headers.append("Set-Cookie", sessionCookie(token, SESSION_MAX_AGE));
  headers.append("Set-Cookie", `oauth_state=; HttpOnly; Secure; SameSite=Lax; Path=/api/auth; Max-Age=0`);
  return new Response(null, { status: 302, headers });
}

async function handleLogout(request: Request, env: Env): Promise<Response> {
  const token = parseCookies(request).session;
  if (token) {
    await env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(await sha256hex(token)).run();
  }
  return json({ ok: true }, 200, {
    "Set-Cookie": `session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`,
  });
}

async function handleMe(request: Request, env: Env): Promise<Response> {
  const s = await getSession(request, env);
  const user = s ? { id: s.user_id, name: s.name, avatar_url: s.avatar_url, is_admin: !!s.is_admin } : null;
  return json({ user }, 200, { "Cache-Control": "no-store" });
}

// ---- Song page + comments ---------------------------------------------------

async function handleSong(request: Request, env: Env, id: number): Promise<Response> {
  const [songRes, ratingRes, favRes, commentsRes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT s.id, s.filename, s.title_cyr, s.title_lat, s.blurb, s.missing_pdf,
              s.uploader_id, u.name AS uploader_name, u.avatar_url AS uploader_avatar
       FROM songs s LEFT JOIN users u ON u.id = s.uploader_id
       WHERE s.id = ? AND s.status = 'approved'`
    ).bind(id),
    env.DB.prepare(`SELECT AVG(value) AS avg, COUNT(*) AS n FROM ratings WHERE song_id = ?`).bind(id),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM favorites WHERE song_id = ?`).bind(id),
    env.DB.prepare(
      `SELECT c.id, c.parent_id, c.body, c.created_at, c.deleted_at,
              u.id AS user_id, u.name, u.avatar_url,
              COALESCE(SUM(v.value), 0) AS score
       FROM comments c
       JOIN users u ON u.id = c.user_id
       LEFT JOIN comment_votes v ON v.comment_id = c.id
       WHERE c.song_id = ?
       GROUP BY c.id
       ORDER BY c.created_at ASC
       LIMIT 500`
    ).bind(id),
  ]);

  const songRow = (songRes.results?.[0] ?? null) as
    | {
        id: number;
        filename: string;
        title_cyr: string;
        title_lat: string | null;
        blurb: string | null;
        missing_pdf: number;
        uploader_id: number | null;
        uploader_name: string | null;
        uploader_avatar: string | null;
      }
    | null;
  if (!songRow) return json({ error: "Song not found" }, 404, { "Cache-Control": "no-store" });

  const rating = (ratingRes.results?.[0] ?? {}) as { avg: number | null; n: number };
  const fav = (favRes.results?.[0] ?? {}) as { n: number };

  type CommentRow = {
    id: number;
    parent_id: number | null;
    body: string;
    created_at: string;
    deleted_at: string | null;
    user_id: number;
    name: string;
    avatar_url: string | null;
    score: number;
  };
  const rows = (commentsRes.results ?? []) as CommentRow[];
  // Deleted comments vanish — except deleted top-level comments that still
  // have live replies, which become tombstones so the thread keeps context.
  const hasLiveReply = new Set(rows.filter((r) => !r.deleted_at && r.parent_id !== null).map((r) => r.parent_id));
  const comments = rows
    .filter((r) => (r.deleted_at ? r.parent_id === null && hasLiveReply.has(r.id) : true))
    .map((r) =>
      r.deleted_at
        ? { id: r.id, parent_id: null as number | null, deleted: true, score: r.score, created_at: r.created_at }
        : {
            id: r.id,
            parent_id: r.parent_id,
            user: { id: r.user_id, name: r.name, avatar_url: r.avatar_url },
            body: r.body,
            created_at: r.created_at,
            score: r.score,
            my_vote: 0,
          }
    ) as Array<Record<string, unknown> & { id: number; deleted?: boolean; my_vote?: number }>;

  let me: { rating: number | null; favorited: boolean } | null = null;
  const session = await getSession(request, env);
  if (session) {
    const [myRating, myFav, myVotes] = await env.DB.batch([
      env.DB.prepare(`SELECT value FROM ratings WHERE song_id = ? AND user_id = ?`).bind(id, session.user_id),
      env.DB.prepare(`SELECT 1 AS x FROM favorites WHERE song_id = ? AND user_id = ?`).bind(id, session.user_id),
      env.DB.prepare(
        `SELECT v.comment_id, v.value FROM comment_votes v
         JOIN comments c ON c.id = v.comment_id
         WHERE v.user_id = ? AND c.song_id = ?`
      ).bind(session.user_id, id),
    ]);
    me = {
      rating: ((myRating.results?.[0] as { value?: number } | undefined)?.value) ?? null,
      favorited: (myFav.results?.length ?? 0) > 0,
    };
    const voteMap = new Map(
      ((myVotes.results ?? []) as { comment_id: number; value: number }[]).map(
        (v) => [v.comment_id, v.value] as [number, number]
      )
    );
    for (const c of comments) if (!c.deleted) c.my_vote = voteMap.get(c.id) ?? 0;
  }

  return json(
    {
      song: {
        id: songRow.id,
        f: songRow.missing_pdf ? null : songRow.filename,
        t: songRow.title_cyr,
        l: songRow.title_lat ?? "",
        blurb: songRow.blurb,
        uploader: songRow.uploader_id
          ? { id: songRow.uploader_id, name: songRow.uploader_name, avatar_url: songRow.uploader_avatar }
          : null,
        avg_rating: rating.avg,
        rating_count: rating.n,
        favorite_count: fav.n,
      },
      comments,
      me,
    },
    200,
    { "Cache-Control": "no-store" }
  );
}

// RFC 5987 value for Content-Disposition filename* (UTF-8 titles survive).
function encodeRFC5987(s: string): string {
  return encodeURIComponent(s).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

async function handleDownload(env: Env, id: number): Promise<Response> {
  const row = await env.DB.prepare(
    `SELECT filename, title_cyr, missing_pdf FROM songs WHERE id = ? AND status = 'approved'`
  )
    .bind(id)
    .first<{ filename: string; title_cyr: string; missing_pdf: number }>();
  if (!row || row.missing_pdf) return json({ error: "Song not found" }, 404);

  const obj = await env.BUCKET.get("public/" + row.filename);
  if (!obj) return json({ error: "PDF not found" }, 404);

  // A real download button needs same-origin + attachment: the `download`
  // attribute is ignored cross-origin (pdf.pesnarka.mk vs pesnarka.mk).
  return new Response(obj.body, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${row.filename}"; filename*=UTF-8''${encodeRFC5987(
        row.title_cyr
      )}.pdf`,
      "Content-Length": String(obj.size),
      "Cache-Control": "public, max-age=86400",
    },
  });
}

async function songIsApproved(env: Env, id: number): Promise<boolean> {
  const row = await env.DB.prepare(`SELECT 1 AS x FROM songs WHERE id = ? AND status = 'approved'`).bind(id).first();
  return !!row;
}

async function handlePostComment(request: Request, env: Env, id: number): Promise<Response> {
  const session = await getSession(request, env);
  if (!session) return json({ error: "Sign in required" }, 401);

  const payload = (await request.json().catch(() => ({}))) as { body?: unknown; parent_id?: unknown };
  const body = String(payload.body ?? "").trim();
  if (!body) return json({ error: "Comment is empty" }, 400);
  if (body.length > MAX_COMMENT_LEN) return json({ error: `Comment too long (max ${MAX_COMMENT_LEN})` }, 400);

  const rate = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM comments WHERE user_id = ? AND created_at > datetime('now', '-1 hour')`
  )
    .bind(session.user_id)
    .first<{ n: number }>();
  if ((rate?.n ?? 0) >= COMMENTS_PER_HOUR) return json({ error: "Too many comments, try later" }, 429);

  if (!(await songIsApproved(env, id))) return json({ error: "Song not found" }, 404);

  let parentId: number | null = null;
  if (payload.parent_id !== undefined && payload.parent_id !== null) {
    parentId = Number(payload.parent_id);
    if (!Number.isInteger(parentId) || parentId < 1) return json({ error: "Invalid parent comment" }, 400);
    const parent = await env.DB.prepare(
      `SELECT song_id, parent_id FROM comments WHERE id = ? AND deleted_at IS NULL`
    )
      .bind(parentId)
      .first<{ song_id: number; parent_id: number | null }>();
    // One level deep: the parent must be a live top-level comment on this song.
    if (!parent || parent.song_id !== id || parent.parent_id !== null) {
      return json({ error: "Invalid parent comment" }, 400);
    }
  }

  const created = await env.DB.prepare(
    `INSERT INTO comments (song_id, user_id, body, parent_id) VALUES (?, ?, ?, ?) RETURNING id, created_at`
  )
    .bind(id, session.user_id, body, parentId)
    .first<{ id: number; created_at: string }>();

  return json(
    {
      id: created!.id,
      parent_id: parentId,
      user: { id: session.user_id, name: session.name, avatar_url: session.avatar_url },
      body,
      created_at: created!.created_at,
      score: 0,
      my_vote: 0,
    },
    201
  );
}

async function handleDeleteComment(request: Request, env: Env, id: number): Promise<Response> {
  const session = await getSession(request, env);
  const isAdmin = await isAdminRequest(request, env, session);

  const row = await env.DB.prepare(
    `SELECT user_id FROM comments WHERE id = ? AND deleted_at IS NULL`
  )
    .bind(id)
    .first<{ user_id: number }>();
  if (!row) return json({ error: "Comment not found" }, 404);

  if (!isAdmin && (!session || session.user_id !== row.user_id)) {
    return json({ error: "Forbidden" }, 403);
  }

  await env.DB.prepare(`UPDATE comments SET deleted_at = datetime('now') WHERE id = ?`).bind(id).run();
  return json({ ok: true });
}

async function handleVote(request: Request, env: Env, id: number): Promise<Response> {
  const session = await getSession(request, env);
  if (!session) return json({ error: "Sign in required" }, 401);

  const payload = (await request.json().catch(() => ({}))) as { value?: unknown };
  const value = payload.value;
  if (typeof value !== "number" || ![-1, 0, 1].includes(value)) {
    return json({ error: "Vote must be -1, 0 or 1" }, 400);
  }

  const exists = await env.DB.prepare(`SELECT 1 AS x FROM comments WHERE id = ? AND deleted_at IS NULL`)
    .bind(id)
    .first();
  if (!exists) return json({ error: "Comment not found" }, 404);

  if (value === 0) {
    await env.DB.prepare(`DELETE FROM comment_votes WHERE user_id = ? AND comment_id = ?`)
      .bind(session.user_id, id)
      .run();
  } else {
    await env.DB.prepare(
      `INSERT INTO comment_votes (user_id, comment_id, value) VALUES (?, ?, ?)
       ON CONFLICT(user_id, comment_id) DO UPDATE SET value = excluded.value`
    )
      .bind(session.user_id, id, value)
      .run();
  }

  const agg = await env.DB.prepare(`SELECT COALESCE(SUM(value), 0) AS score FROM comment_votes WHERE comment_id = ?`)
    .bind(id)
    .first<{ score: number }>();
  return json({ score: agg?.score ?? 0, my_vote: value });
}

async function handleAdminComments(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT c.id, c.parent_id, c.body, c.created_at, c.song_id, s.title_cyr AS song_title, u.name AS user_name
     FROM comments c
     JOIN songs s ON s.id = c.song_id
     JOIN users u ON u.id = c.user_id
     WHERE c.deleted_at IS NULL
     ORDER BY c.created_at DESC LIMIT 50`
  ).all();
  return json({ comments: results ?? [] });
}

// ---- Ratings + favorites ----------------------------------------------------

async function handleRating(request: Request, env: Env, id: number): Promise<Response> {
  const session = await getSession(request, env);
  if (!session) return json({ error: "Sign in required" }, 401);

  const payload = (await request.json().catch(() => ({}))) as { value?: unknown };
  const value = Number(payload.value);
  if (!Number.isInteger(value) || value < 1 || value > 5) return json({ error: "Rating must be 1–5" }, 400);

  if (!(await songIsApproved(env, id))) return json({ error: "Song not found" }, 404);

  await env.DB.prepare(
    `INSERT INTO ratings (user_id, song_id, value) VALUES (?, ?, ?)
     ON CONFLICT(user_id, song_id) DO UPDATE SET value = excluded.value`
  )
    .bind(session.user_id, id, value)
    .run();

  const agg = await env.DB.prepare(`SELECT AVG(value) AS avg, COUNT(*) AS n FROM ratings WHERE song_id = ?`)
    .bind(id)
    .first<{ avg: number | null; n: number }>();
  return json({ avg_rating: agg?.avg ?? null, rating_count: agg?.n ?? 0, my_rating: value });
}

async function handleFavorite(request: Request, env: Env, id: number): Promise<Response> {
  const session = await getSession(request, env);
  if (!session) return json({ error: "Sign in required" }, 401);

  const payload = (await request.json().catch(() => ({}))) as { on?: unknown };
  const on = payload.on === true;

  if (!(await songIsApproved(env, id))) return json({ error: "Song not found" }, 404);

  if (on) {
    await env.DB.prepare(`INSERT OR IGNORE INTO favorites (user_id, song_id) VALUES (?, ?)`)
      .bind(session.user_id, id)
      .run();
  } else {
    await env.DB.prepare(`DELETE FROM favorites WHERE user_id = ? AND song_id = ?`).bind(session.user_id, id).run();
  }

  const agg = await env.DB.prepare(`SELECT COUNT(*) AS n FROM favorites WHERE song_id = ?`)
    .bind(id)
    .first<{ n: number }>();
  return json({ favorited: on, favorite_count: agg?.n ?? 0 });
}

async function handleMyFavorites(request: Request, env: Env): Promise<Response> {
  const session = await getSession(request, env);
  if (!session) return json({ error: "Sign in required" }, 401);
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.title_cyr AS t, s.filename AS f
     FROM favorites fv JOIN songs s ON s.id = fv.song_id
     WHERE fv.user_id = ? ORDER BY fv.created_at DESC`
  )
    .bind(session.user_id)
    .all();
  return json({ favorites: results ?? [] }, 200, { "Cache-Control": "no-store" });
}

// ---- Profiles + leaderboard -------------------------------------------------

async function handleUser(request: Request, env: Env, id: number): Promise<Response> {
  const [userRes, upCountRes, cmtCountRes, uploadsRes] = await env.DB.batch([
    env.DB.prepare(`SELECT id, name, avatar_url, created_at FROM users WHERE id = ?`).bind(id),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM songs WHERE uploader_id = ? AND status = 'approved'`).bind(id),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM comments WHERE user_id = ? AND deleted_at IS NULL`).bind(id),
    env.DB.prepare(
      `SELECT id, title_cyr AS t, filename AS f FROM songs
       WHERE uploader_id = ? AND status = 'approved' ORDER BY reviewed_at DESC`
    ).bind(id),
  ]);

  const user = (userRes.results?.[0] ?? null) as
    | { id: number; name: string; avatar_url: string | null; created_at: string }
    | null;
  if (!user) return json({ error: "User not found" }, 404);

  const uploadCount = ((upCountRes.results?.[0] as { n?: number } | undefined)?.n) ?? 0;
  const commentCount = ((cmtCountRes.results?.[0] as { n?: number } | undefined)?.n) ?? 0;

  const out: Record<string, unknown> = {
    user,
    upload_count: uploadCount,
    comment_count: commentCount,
    badges: badgesFor(uploadCount, commentCount),
    uploads: uploadsRes.results ?? [],
  };

  const session = await getSession(request, env);
  if (session && session.user_id === id) {
    const favs = await env.DB.prepare(
      `SELECT s.id, s.title_cyr AS t, s.filename AS f
       FROM favorites fv JOIN songs s ON s.id = fv.song_id
       WHERE fv.user_id = ? ORDER BY fv.created_at DESC`
    )
      .bind(id)
      .all();
    out.favorites = favs.results ?? [];
  }

  return json(out, 200, { "Cache-Control": "public, max-age=60" });
}

async function handleLeaderboard(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT u.id, u.name, u.avatar_url, COUNT(*) AS uploads
     FROM songs s JOIN users u ON u.id = s.uploader_id
     WHERE s.status = 'approved' AND u.google_sub NOT LIKE 'legacy:%'
     GROUP BY u.id ORDER BY uploads DESC, u.name LIMIT 20`
  ).all<{ id: number; name: string; avatar_url: string | null; uploads: number }>();

  const leaders = (results ?? []).map((r) => ({ ...r, badges: badgesFor(r.uploads, 0) }));
  return json({ leaders }, 200, { "Cache-Control": "public, max-age=300" });
}

// ---- Admin (existing) -------------------------------------------------------

async function handleAdminPending(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT id, filename, title_cyr, title_lat, contact, pending_key, submitted_at
     FROM songs
     WHERE status = 'pending'
     ORDER BY submitted_at ASC`
  ).all<SongRow>();

  const pending = (results ?? []).map((r) => ({
    id: r.id,
    filename: r.filename,
    title_cyr: r.title_cyr,
    title_lat: r.title_lat,
    contact: r.contact,
    pending_key: r.pending_key,
    submitted_at: r.submitted_at,
    preview_url: `/api/admin/preview/${r.id}`,
  }));

  return json({ pending });
}

async function handleAdminApprove(request: Request, env: Env, id: number): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as { filename?: string };
  const row = await env.DB.prepare(
    `SELECT id, filename, pending_key, status FROM songs WHERE id = ?`
  )
    .bind(id)
    .first<SongRow>();

  if (!row) return json({ error: "Submission not found" }, 404);
  if (row.status !== "pending") return json({ error: "Submission is not pending" }, 400);
  if (!row.pending_key) return json({ error: "Missing pending file key" }, 400);

  let filename = body.filename ? sanitizeFilename(body.filename) : null;
  if (body.filename && !filename) return json({ error: "Invalid filename; use e.g. 3251.pdf" }, 400);
  if (!filename) filename = await nextNumericFilename(env.DB);

  const existing = await env.DB.prepare(
    `SELECT id FROM songs WHERE filename = ? AND status = 'approved'`
  )
    .bind(filename)
    .first();
  if (existing) return json({ error: `Filename ${filename} already approved` }, 409);

  const pendingObj = await env.BUCKET.get(row.pending_key);
  if (!pendingObj) return json({ error: "Pending PDF missing in storage" }, 404);

  const publicKey = `public/${filename}`;
  await env.BUCKET.put(publicKey, pendingObj.body, {
    httpMetadata: { contentType: "application/pdf" },
  });
  await env.BUCKET.delete(row.pending_key);

  await env.DB.prepare(
    `UPDATE songs
     SET filename = ?, status = 'approved', pending_key = NULL, reviewed_at = datetime('now')
     WHERE id = ?`
  )
    .bind(filename, id)
    .run();

  // Kick the sync workflow so the song appears in search within ~2 min
  // (nightly sync remains the backstop). Best-effort: approval already succeeded.
  if (env.GITHUB_SYNC_TOKEN) {
    try {
      const resp = await fetch(
        `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/sync-songs.yml/dispatches`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${env.GITHUB_SYNC_TOKEN}`,
            Accept: "application/vnd.github+json",
            "User-Agent": "pesnarka-worker",
          },
          body: JSON.stringify({ ref: "main" }),
        }
      );
      if (!resp.ok) console.error("sync dispatch failed", resp.status, await resp.text());
    } catch (err) {
      console.error("sync dispatch failed", err);
    }
  }

  return json({
    ok: true,
    id,
    filename,
    public_url: `${env.PDF_PUBLIC_BASE}${filename}`,
  });
}

async function handleAdminPreview(env: Env, id: number): Promise<Response> {
  const row = await env.DB.prepare(
    `SELECT pending_key, status FROM songs WHERE id = ?`
  )
    .bind(id)
    .first<SongRow>();

  if (!row || row.status !== "pending" || !row.pending_key) {
    return json({ error: "Pending submission not found" }, 404);
  }

  const obj = await env.BUCKET.get(row.pending_key);
  if (!obj) return json({ error: "Pending PDF missing in storage" }, 404);

  const headers = new Headers();
  headers.set("Content-Type", "application/pdf");
  headers.set("Content-Disposition", "inline");
  if (obj.etag) headers.set("ETag", obj.etag);
  return new Response(obj.body, { headers });
}

async function handleAdminReject(env: Env, id: number): Promise<Response> {
  const row = await env.DB.prepare(
    `SELECT id, pending_key, status FROM songs WHERE id = ?`
  )
    .bind(id)
    .first<SongRow>();

  if (!row) return json({ error: "Submission not found" }, 404);
  if (row.status !== "pending") return json({ error: "Submission is not pending" }, 400);

  if (row.pending_key) await env.BUCKET.delete(row.pending_key);

  await env.DB.prepare(
    `UPDATE songs SET status = 'rejected', pending_key = NULL, reviewed_at = datetime('now') WHERE id = ?`
  )
    .bind(id)
    .run();

  return json({ ok: true, id });
}

type RouteHandler = (request: Request, env: Env, match: RegExpMatchArray) => Promise<Response>;

type Route = {
  method: string;
  pattern: RegExp;
  handler: RouteHandler;
};

const routes: Route[] = [
  { method: "GET", pattern: /^\/api\/health$/, handler: async () => json({ ok: true }) },
  { method: "GET", pattern: /^\/api\/songs\.json$/, handler: async (_req, env) => handleSongsJson(env) },
  { method: "POST", pattern: /^\/api\/submit$/, handler: async (req, env) => handleSubmit(req, env) },

  // Auth
  { method: "GET", pattern: /^\/api\/auth\/login$/, handler: async (req, env) => handleAuthLogin(req, env) },
  { method: "GET", pattern: /^\/api\/auth\/callback$/, handler: async (req, env) => handleAuthCallback(req, env) },
  { method: "POST", pattern: /^\/api\/auth\/logout$/, handler: async (req, env) => handleLogout(req, env) },
  { method: "GET", pattern: /^\/api\/me$/, handler: async (req, env) => handleMe(req, env) },
  { method: "GET", pattern: /^\/api\/me\/favorites$/, handler: async (req, env) => handleMyFavorites(req, env) },

  // Song page + comments
  { method: "GET", pattern: /^\/api\/song\/(\d+)$/, handler: async (req, env, m) => handleSong(req, env, Number(m[1])) },
  { method: "GET", pattern: /^\/api\/song\/(\d+)\/download$/, handler: async (_req, env, m) => handleDownload(env, Number(m[1])) },
  { method: "POST", pattern: /^\/api\/song\/(\d+)\/comments$/, handler: async (req, env, m) => handlePostComment(req, env, Number(m[1])) },
  { method: "PUT", pattern: /^\/api\/song\/(\d+)\/rating$/, handler: async (req, env, m) => handleRating(req, env, Number(m[1])) },
  { method: "PUT", pattern: /^\/api\/song\/(\d+)\/favorite$/, handler: async (req, env, m) => handleFavorite(req, env, Number(m[1])) },
  { method: "DELETE", pattern: /^\/api\/comments\/(\d+)$/, handler: async (req, env, m) => handleDeleteComment(req, env, Number(m[1])) },
  { method: "PUT", pattern: /^\/api\/comments\/(\d+)\/vote$/, handler: async (req, env, m) => handleVote(req, env, Number(m[1])) },

  // Profiles + leaderboard
  { method: "GET", pattern: /^\/api\/users\/(\d+)$/, handler: async (req, env, m) => handleUser(req, env, Number(m[1])) },
  { method: "GET", pattern: /^\/api\/leaderboard$/, handler: async (_req, env) => handleLeaderboard(env) },

  // Admin
  {
    method: "GET",
    pattern: /^\/api\/admin\/pending$/,
    handler: async (req, env) => (await requireAdmin(req, env)) ?? handleAdminPending(env),
  },
  {
    method: "GET",
    pattern: /^\/api\/admin\/comments$/,
    handler: async (req, env) => (await requireAdmin(req, env)) ?? handleAdminComments(env),
  },
  {
    method: "GET",
    pattern: /^\/api\/admin\/preview\/(\d+)$/,
    handler: async (req, env, m) => (await requireAdmin(req, env)) ?? handleAdminPreview(env, Number(m[1])),
  },
  {
    method: "POST",
    pattern: /^\/api\/admin\/approve\/(\d+)$/,
    handler: async (req, env, m) => (await requireAdmin(req, env)) ?? handleAdminApprove(req, env, Number(m[1])),
  },
  {
    method: "POST",
    pattern: /^\/api\/admin\/reject\/(\d+)$/,
    handler: async (req, env, m) => (await requireAdmin(req, env)) ?? handleAdminReject(env, Number(m[1])),
  },
];

async function route(request: Request, env: Env, pathname: string): Promise<Response> {
  for (const r of routes) {
    if (r.method !== request.method) continue;
    const match = pathname.match(r.pattern);
    if (match) return r.handler(request, env, match);
  }
  return json({ error: "Not found" }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const allowed = parseList(env.ALLOWED_ORIGINS);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin, allowed) });
    }

    let response: Response;
    try {
      response = await route(request, env, url.pathname);
    } catch (err) {
      console.error(err);
      response = json({ error: "Internal server error" }, 500);
    }

    return withCors(response, origin, allowed);
  },
};
