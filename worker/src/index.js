const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]{2,}$/;
const enc = new TextEncoder();

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/subscribe") return await subscribe(request, env);
      if (url.pathname === "/confirm" || url.pathname === "/unsubscribe")
        return await linkAction(request, env, url);
      return new Response("Not found", { status: 404 });
    } catch (err) {
      console.error(err.stack || err);
      return json({ error: "Something went wrong. Please try again later." }, 500, cors(request, env));
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(checkFeed(env));
  },
};

/* ---------- subscribe ---------- */

function cors(request, env) {
  const origin = request.headers.get("Origin");
  if (!env.ALLOWED_ORIGINS.split(",").includes(origin)) return null;
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
  };
}

const json = (data, status, headers) =>
  Response.json(data, { status, headers: headers || {} });

async function subscribe(request, env) {
  const headers = cors(request, env);
  if (!headers) return json({ error: "Forbidden" }, 403);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);

  const ip = request.headers.get("CF-Connecting-IP") || "local";
  if (env.RATE_LIMITER && !(await env.RATE_LIMITER.limit({ key: ip })).success)
    return json({ error: "Too many attempts. Try again in a minute." }, 429, headers);

  const raw = await request.text();
  if (raw.length > 5000) return json({ error: "Request too large" }, 413, headers);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: "Invalid request" }, 400, headers); }

  const email = String(body?.email || "").trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email))
    return json({ error: "Please enter a valid email address." }, 400, headers);

  const check = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: String(body.token || ""), remoteip: ip }),
  });
  if (!(await check.json()).success)
    return json({ error: "Verification failed. Please try again." }, 400, headers);

  let needsConfirm = env.DOUBLE_OPT_IN !== "false";
  if (!needsConfirm) {
    // Someone who unsubscribed earlier must always confirm again
    const existing = await resend(env, "GET", `/contacts/${encodeURIComponent(email)}`);
    needsConfirm = existing.data?.unsubscribed === true;
  }

  if (needsConfirm) {
    // Rounded to the hour: repeated requests produce the same email, and Resend sends it once
    const hour = Math.floor(Date.now() / 3600000);
    const token = await sign(env, { p: "confirm", e: email, x: (hour + 49) * 3600000 });
    await sendTemplate(env, email, "confirm-subscription",
      { CONFIRM_URL: `${env.API_URL}/confirm?t=${token}` }, `confirm/${await hash(email)}/${hour}`);
    return json({ message: "Almost done! Check your inbox and confirm your subscription." }, 200, headers);
  }

  await activate(env, email);
  return json({ message: "You are subscribed! We sent you a welcome email." }, 200, headers);
}

async function activate(env, email) {
  const path = `/contacts/${encodeURIComponent(email)}`;
  const found = await resend(env, "GET", path);
  if (found.status === 404) {
    must(await resend(env, "POST", "/contacts",
      { email, unsubscribed: false, segments: [{ id: env.SEGMENT_ID }] }));
  } else {
    must(found);
    must(await resend(env, "PATCH", path, { unsubscribed: false }));
    const added = await resend(env, "POST", `${path}/segments/${env.SEGMENT_ID}`);
    if (added.status !== 409) must(added);
  }
  const token = await sign(env, { p: "unsubscribe", e: email });
  await sendTemplate(env, email, "welcome",
    { OPT_OUT_URL: `${env.API_URL}/unsubscribe?t=${token}` }, `welcome/${await hash(email)}`);
}

/* ---------- confirm and unsubscribe links ---------- */

async function linkAction(request, env, url) {
  const purpose = url.pathname.slice(1);
  const data = await verify(env, url.searchParams.get("t"));
  if (!data || data.p !== purpose) return html("<p>This link is invalid or has expired.</p>", env, 400);

  // GET only shows a button, so mail scanners that open links change nothing
  if (request.method === "GET") {
    const label = purpose === "confirm" ? "Confirm subscription" : "Unsubscribe";
    return html(`<form method="post"><button style="font-size:18px;padding:10px 20px">${label}</button></form>`, env);
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

  if (purpose === "confirm") {
    await activate(env, data.e);
    return html("<p>Your subscription is confirmed. Thank you!</p>", env);
  }
  must(await resend(env, "PATCH", `/contacts/${encodeURIComponent(data.e)}`, { unsubscribed: true }));
  return html("<p>You have been unsubscribed.</p>", env);
}

function html(body, env, status = 200) {
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>aizenimr.com</title><body style="font-family:sans-serif;text-align:center;padding:60px 20px">${body}<p><a href="${env.SITE_URL}">Back to the blog</a></p>`,
    { status, headers: { "Content-Type": "text/html;charset=utf-8", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" } });
}

/* ---------- signed tokens ---------- */

const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const hmacKey = (env) => crypto.subtle.importKey("raw", enc.encode(env.TOKEN_SECRET),
  { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
const hash = async (s) => b64(await crypto.subtle.digest("SHA-256", enc.encode(s)));

async function sign(env, data) {
  const payload = b64(enc.encode(JSON.stringify(data)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env), enc.encode(payload));
  return `${payload}.${b64(sig)}`;
}

async function verify(env, token) {
  try {
    const [payload, sig] = token.split(".");
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(env), unb64(sig), enc.encode(payload));
    if (!ok) return null;
    const data = JSON.parse(new TextDecoder().decode(unb64(payload)));
    return data.x && data.x < Date.now() ? null : data;
  } catch { return null; }
}

/* ---------- Resend ---------- */

async function resend(env, method, path, body, extra = {}) {
  const res = await fetch("https://api.resend.com" + path, {
    method,
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json", ...extra },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => null) };
}

function must(r) {
  if (!r.ok) throw new Error(`Resend ${r.status}: ${JSON.stringify(r.data)}`);
  return r.data;
}

async function sendTemplate(env, to, id, variables, idempotencyKey) {
  const r = await resend(env, "POST", "/emails",
    { from: env.FROM, to: [to], template: { id, variables } },
    { "Idempotency-Key": idempotencyKey });
  if (r.status !== 409) must(r);
}

/* ---------- RSS to Broadcast ---------- */

function decode(s) {
  const named = { lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", amp: "&",
    rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", ndash: "–", mdash: "—" };
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] !== "#") return named[e] ?? m;
    return String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  });
}

const escapeHtml = (s) => s.replace(/[&<>"{}]/g, (c) => `&#${c.charCodeAt(0)};`);

function parseFeed(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item]) => {
    const tag = (name) => {
      const m = item.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`));
      if (!m) return "";
      const cdata = m[1].match(/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/);
      return cdata ? cdata[1] : decode(m[1].trim());
    };
    const link = tag("link");
    let summary = decode(tag("description").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
    if (summary.length > 300) summary = summary.slice(0, 300) + "…";
    return { guid: tag("guid") || link, link, title: tag("title"), summary, date: Date.parse(tag("pubDate")) };
  });
}

async function checkFeed(env) {
  const res = await fetch(env.RSS_URL, { headers: { "Cache-Control": "no-cache" } });
  if (!res.ok) throw new Error(`RSS fetch failed: ${res.status}`);
  const posts = parseFeed(await res.text())
    .filter((p) => p.link && new URL(p.link).pathname.startsWith(env.POST_PATH));

  const { results } = await env.DB.prepare("SELECT guid FROM posts").all();
  const known = new Set(results.map((r) => r.guid));
  const record = (guid, status) => env.DB
    .prepare("INSERT OR IGNORE INTO posts (guid, status) VALUES (?, ?)").bind(guid, status).run();

  // First run: remember existing posts without emailing anyone
  if (!known.has("__init__")) {
    for (const p of posts) await record(p.guid, "seeded");
    await record("__init__", "seeded");
    console.log(`Seeded ${posts.length} posts`);
    return;
  }

  const fresh = posts.filter((p) => !known.has(p.guid));
  const maxAge = Number(env.MAX_AGE_DAYS) * 86400000;
  const recent = fresh.filter((p) => Date.now() - p.date < maxAge);
  // Old items, or many at once (changed URLs, migration), are never emailed
  const toSend = recent.length > 3 ? [] : recent.sort((a, b) => a.date - b.date);
  for (const p of fresh) if (!toSend.includes(p)) await record(p.guid, "skipped");

  for (const post of toSend) {
    const claim = await record(post.guid, "claimed"); // only one run can claim a post
    if (claim.meta.changes !== 1) continue;
    let id;
    try {
      id = await createDraft(env, post);
    } catch (err) {
      await env.DB.prepare("DELETE FROM posts WHERE guid = ?").bind(post.guid).run(); // retry next run
      throw err;
    }
    await env.DB.prepare("UPDATE posts SET status = 'drafted', broadcast_id = ? WHERE guid = ?")
      .bind(id, post.guid).run();
    // If this fails there is no automatic retry: send the draft from the Resend dashboard
    must(await resend(env, "POST", `/broadcasts/${id}/send`, {}));
    await env.DB.prepare("UPDATE posts SET status = 'sent' WHERE guid = ?").bind(post.guid).run();
    console.log("Sent", post.link);
  }
}

async function createDraft(env, post) {
  const tpl = must(await resend(env, "GET", "/templates/new-post"));
  if (!tpl.html.includes("{{{OPT_OUT_URL}}}")) throw new Error("Template has no unsubscribe link");
  const fill = (text, values) => Object.entries(values)
    .reduce((out, [k, v]) => out.split(`{{{${k}}}}`).join(v), text);

  return must(await resend(env, "POST", "/broadcasts", {
    segment_id: env.SEGMENT_ID,
    from: env.FROM,
    name: post.title.slice(0, 70),
    subject: fill(tpl.subject || "New post: {{{POST_TITLE}}}", { POST_TITLE: post.title }),
    html: fill(tpl.html, {
      POST_TITLE: escapeHtml(post.title),
      POST_SUMMARY: escapeHtml(post.summary),
      POST_URL: escapeHtml(post.link),
      OPT_OUT_URL: "{{{RESEND_UNSUBSCRIBE_URL}}}", // Resend makes a personal link per recipient
    }),
  })).id;
}