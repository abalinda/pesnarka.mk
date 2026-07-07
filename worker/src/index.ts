export interface Env {
  BUCKET: R2Bucket;
  DB: D1Database;
  PDF_PUBLIC_BASE: string;
  ALLOWED_ORIGINS: string;
  TURNSTILE_SECRET_KEY: string;
  ADMIN_SECRET: string;
}

const MAX_PDF_BYTES = 15 * 1024 * 1024; // 15 MB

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

function parseAllowedOrigins(raw: string): string[] {
  return raw
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
}

function corsHeaders(origin: string | null, allowed: string[]): Record<string, string> {
  if (!origin || !allowed.includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Admin-Secret",
    "Access-Control-Max-Age": "86400",
  };
}

function withCors(response: Response, origin: string | null, allowed: string[]): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(corsHeaders(origin, allowed))) headers.set(k, v);
  return new Response(response.body, { status: response.status, headers });
}

function requireAdmin(request: Request, env: Env): Response | null {
  const secret = request.headers.get("X-Admin-Secret");
  if (!secret || secret !== env.ADMIN_SECRET) {
    return json({ error: "Unauthorized" }, 401);
  }
  return null;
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
    `SELECT filename, title_cyr, title_lat
     FROM songs
     WHERE status = 'approved'
     ORDER BY title_cyr COLLATE NOCASE`
  ).all<{ filename: string; title_cyr: string; title_lat: string | null }>();

  const songs = (results ?? []).map((r) => ({
    f: r.filename,
    t: r.title_cyr,
    l: r.title_lat ?? "",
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
      `INSERT INTO songs (filename, title_cyr, title_lat, status, pending_key, contact)
       VALUES (?, ?, ?, 'pending', ?, ?)`
    )
      .bind(provisionalFilename, titleCyr, titleLat || null, pendingKey, contact || null)
      .run();
  } catch (err) {
    await env.BUCKET.delete(pendingKey);
    throw err;
  }

  return json({ ok: true, message: "Submission received and pending review." }, 201);
}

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
  {
    method: "GET",
    pattern: /^\/api\/admin\/pending$/,
    handler: async (req, env) => requireAdmin(req, env) ?? handleAdminPending(env),
  },
  {
    method: "GET",
    pattern: /^\/api\/admin\/preview\/(\d+)$/,
    handler: async (req, env, m) => requireAdmin(req, env) ?? handleAdminPreview(env, Number(m[1])),
  },
  {
    method: "POST",
    pattern: /^\/api\/admin\/approve\/(\d+)$/,
    handler: async (req, env, m) => requireAdmin(req, env) ?? handleAdminApprove(req, env, Number(m[1])),
  },
  {
    method: "POST",
    pattern: /^\/api\/admin\/reject\/(\d+)$/,
    handler: async (req, env, m) => requireAdmin(req, env) ?? handleAdminReject(env, Number(m[1])),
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
    const allowed = parseAllowedOrigins(env.ALLOWED_ORIGINS);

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
