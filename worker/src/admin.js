// Admin web portal (emergency access and, until the iPhone admin app exists, the main one).
//
// Login with ADMIN_PASSWORD (worker secret, set by the operator), session cookie signed with
// SESSION_KEY (secret), 12 hours. POST requests must come from this origin (CSRF). Five wrong
// passwords lock the client out for 15 minutes.

import { date, escapeHtml, page, randomToken, sha256, REASONS } from "./html.js";

const SESSION_MS = 12 * 60 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;
const COOKIE = "apphub_session";

async function hmac(key, text) {
  const cryptoKey = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(text));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function equal(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function loggedIn(request, env) {
  const cookie = (request.headers.get("Cookie") || "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  const [expires, signature] = (cookie?.slice(COOKIE.length + 1) || "").split(".");
  if (!expires || !signature || Number(expires) < Date.now() || !env.SESSION_KEY) return false;
  return equal(signature, await hmac(env.SESSION_KEY, expires));
}

/** Client key for the lockout: a hash of the IP address, not the address itself. */
async function client(request) {
  return sha256(`login:${request.headers.get("CF-Connecting-IP") || "unknown"}`);
}

// A form from this site: the Origin header, or (browsers that send "null" or nothing) Sec-Fetch-Site.
function sameOrigin(request) {
  const origin = request.headers.get("Origin");
  if (origin && origin !== "null") return origin === new URL(request.url).origin;
  return request.headers.get("Sec-Fetch-Site") === "same-origin";
}

function redirect(location, headers = {}) {
  return new Response(null, { status: 303, headers: { Location: location, ...headers } });
}

function loginPage(message = "", status = 200) {
  return page("AppHub – Anmeldung", `
    ${message ? `<p class="hint">${escapeHtml(message)}</p>` : ""}
    <form method="post" action="/admin/login">
      <label for="password">Passwort</label>
      <input id="password" name="password" type="password" required autocomplete="current-password" autofocus>
      <p><button type="submit">Anmelden</button></p>
    </form>`, status);
}

export async function handleAdmin(request, env) {
  const url = new URL(request.url);
  if (!env.ADMIN_PASSWORD || !env.SESSION_KEY) {
    return page("AppHub – nicht eingerichtet", "<p>Das Admin-Passwort ist noch nicht gesetzt.</p>", 503);
  }
  if (request.method === "POST" && !sameOrigin(request)) return new Response("Nicht erlaubt", { status: 403 });

  if (url.pathname === "/admin/login" && request.method === "POST") return login(request, env);
  if (!(await loggedIn(request, env))) return loginPage();

  if (request.method === "POST") {
    const form = await request.formData();
    switch (url.pathname) {
      case "/admin/logout":
        return redirect("/admin", { "Set-Cookie": `${COOKIE}=; Path=/admin; Max-Age=0; HttpOnly; Secure; SameSite=Strict` });
      case "/admin/invite":
        return createInvite(url, env, form);
      case "/admin/invite/state":
        await env.DB.prepare("UPDATE invites SET revoked = ? WHERE id = ?").bind(form.get("revoked") === "1" ? 1 : 0, Number(form.get("id"))).run();
        return redirect("/admin#invites");
      case "/admin/registration": {
        const status = form.get("status");
        if (status === "approved" || status === "rejected") {
          await env.DB.prepare("UPDATE registrations SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
            .bind(status, Date.now(), Number(form.get("id"))).run();
        }
        return redirect("/admin");
      }
    }
    return new Response("Nicht gefunden", { status: 404 });
  }
  if (url.pathname === "/admin") return dashboard(env);
  return new Response("Nicht gefunden", { status: 404 });
}

async function login(request, env) {
  const key = await client(request);
  const attempts = await env.DB.prepare("SELECT failures, last_at FROM login_attempts WHERE client = ?").bind(key).first();
  if (attempts && attempts.failures >= 5 && Date.now() - attempts.last_at < LOCK_MS) {
    return loginPage("Zu viele Fehlversuche. Bitte 15 Minuten warten.", 429);
  }
  const form = await request.formData();
  const given = await sha256(String(form.get("password") || ""));
  if (!equal(given, await sha256(env.ADMIN_PASSWORD))) {
    const failures = attempts && Date.now() - attempts.last_at < LOCK_MS ? attempts.failures + 1 : 1;
    await env.DB.prepare(
      "INSERT INTO login_attempts (client, failures, last_at) VALUES (?, ?, ?) ON CONFLICT(client) DO UPDATE SET failures = excluded.failures, last_at = excluded.last_at"
    ).bind(key, failures, Date.now()).run();
    return loginPage("Passwort falsch.", 401);
  }
  await env.DB.prepare("DELETE FROM login_attempts WHERE client = ?").bind(key).run();
  const expires = String(Date.now() + SESSION_MS);
  const value = `${expires}.${await hmac(env.SESSION_KEY, expires)}`;
  return redirect("/admin", {
    "Set-Cookie": `${COOKIE}=${value}; Path=/admin; Max-Age=${SESSION_MS / 1000}; HttpOnly; Secure; SameSite=Strict`,
  });
}

async function createInvite(url, env, form) {
  const app = String(form.get("app") || "");
  const exists = await env.DB.prepare("SELECT name FROM apps WHERE id = ?").bind(app).first();
  if (!exists) return redirect("/admin");
  const note = String(form.get("note") || "").trim().slice(0, 80) || null;
  const max = Number(form.get("max")) || null;
  const days = Number(form.get("days")) || null;
  const token = randomToken();
  await env.DB.prepare(
    "INSERT INTO invites (token_hash, app_id, note, max_devices, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(await sha256(token), app, note, max && max > 0 ? max : null, days && days > 0 ? Date.now() + days * 86_400_000 : null, Date.now()).run();
  const link = `${url.origin}/i/${token}`;
  return page("Einladungslink erstellt", `
    <p>Für <b>${escapeHtml(exists.name)}</b>${note ? ` (${escapeHtml(note)})` : ""}. Dieser Link wird <b>nur jetzt</b> angezeigt –
    kopieren und verschicken. Gespeichert wird nur eine Prüfsumme; geht er verloren, einfach einen neuen erstellen.</p>
    <p class="link" id="link">${escapeHtml(link)}</p>
    <p><button type="button" onclick="navigator.clipboard.writeText(document.getElementById('link').textContent).then(()=>this.textContent='Kopiert')">Kopieren</button>
    <a class="button secondary" href="/admin">Zurück</a></p>
    <p class="hint">Der Empfänger öffnet den Link in Safari auf dem iPhone oder iPad, gibt Namen und Grund an und
    registriert das Gerät. Die Anfrage erscheint dann hier unter „Offene Anfragen“.</p>`);
}

async function dashboard(env) {
  const [apps, pending, invites, devices] = await Promise.all([
    env.DB.prepare("SELECT id, name FROM apps ORDER BY name").all(),
    env.DB.prepare(
      `SELECT r.id, r.name, r.reason, r.reason_text, r.product, r.version, r.created_at, a.name AS app_name, i.note,
              (SELECT COUNT(*) FROM registrations o WHERE o.udid = r.udid AND o.id <> r.id) AS earlier
       FROM registrations r JOIN apps a ON a.id = r.app_id LEFT JOIN invites i ON i.id = r.invite_id
       WHERE r.status = 'pending' ORDER BY r.created_at`
    ).all(),
    env.DB.prepare(
      `SELECT i.id, i.note, i.max_devices, i.expires_at, i.revoked, i.created_at, a.name AS app_name,
              (SELECT COUNT(DISTINCT udid) FROM registrations r WHERE r.invite_id = i.id) AS used
       FROM invites i JOIN apps a ON a.id = i.app_id ORDER BY i.created_at DESC LIMIT 100`
    ).all(),
    env.DB.prepare(
      `SELECT d.name, d.product, d.registered_at,
              (SELECT status FROM registrations r WHERE r.udid = d.udid ORDER BY r.created_at DESC LIMIT 1) AS status,
              (SELECT a.name FROM registrations r JOIN apps a ON a.id = r.app_id WHERE r.udid = d.udid ORDER BY r.created_at DESC LIMIT 1) AS app_name
       FROM devices d ORDER BY d.registered_at DESC`
    ).all(),
  ]);
  const appOptions = apps.results.map((a) => `<option value="${escapeHtml(a.id)}"${a.id === "streamwatch" ? " selected" : ""}>${escapeHtml(a.name)}</option>`).join("");
  const decision = (id, status, label, cls = "") =>
    `<form class="inline" method="post" action="/admin/registration"><input type="hidden" name="id" value="${id}"><input type="hidden" name="status" value="${status}"><button class="${cls}" type="submit">${label}</button></form>`;
  const pendingHtml = pending.results.length ? pending.results.map((r) => `
    <div class="card">
      <div class="row"><b>${escapeHtml(r.name)}</b><span class="badge pending">offen</span></div>
      <div>${escapeHtml(r.app_name)} · ${escapeHtml(r.product || "Gerät")}${r.note ? ` · Link: ${escapeHtml(r.note)}` : ""}</div>
      <div>Grund: ${escapeHtml(REASONS[r.reason] || r.reason)}${r.reason_text ? ` – ${escapeHtml(r.reason_text)}` : ""}</div>
      <div class="hint">${date(r.created_at)}${r.earlier ? ` · Gerät schon ${r.earlier}× bekannt` : " · neues Gerät"}</div>
      <p>${decision(r.id, "approved", "Freigeben")} ${decision(r.id, "rejected", "Ablehnen", "secondary")}</p>
      <p class="hint">Nach der Freigabe wird die App für dieses Gerät signiert (kommt mit dem nächsten Ausbau).</p>
    </div>`).join("") : `<p class="hint">Keine offenen Anfragen.</p>`;
  const invitesHtml = invites.results.length ? invites.results.map((i) => {
    const expired = i.expires_at && i.expires_at < Date.now();
    const state = i.revoked ? ["revoked", "gesperrt"] : expired ? ["revoked", "abgelaufen"] : ["approved", "aktiv"];
    return `<div class="card">
      <div class="row"><b>${escapeHtml(i.note || "ohne Notiz")}</b><span class="badge ${state[0]}">${state[1]}</span></div>
      <div>${escapeHtml(i.app_name)} · Geräte: ${i.used}${i.max_devices ? ` von ${i.max_devices}` : ""} · erstellt ${date(i.created_at)}${i.expires_at ? ` · gültig bis ${date(i.expires_at)}` : ""}</div>
      <form method="post" action="/admin/invite/state"><input type="hidden" name="id" value="${i.id}"><input type="hidden" name="revoked" value="${i.revoked ? 0 : 1}">
      <p><button class="secondary" type="submit">${i.revoked ? "Wieder freigeben" : "Sperren"}</button></p></form>
    </div>`;
  }).join("") : `<p class="hint">Noch keine Einladungen.</p>`;
  const statusLabel = { pending: "offen", approved: "freigegeben", rejected: "abgelehnt" };
  const devicesHtml = devices.results.map((d) => `<div class="card"><div class="row"><b>${escapeHtml(d.name || "ohne Namen")}</b>
      <span class="badge ${escapeHtml(d.status || "")}">${escapeHtml(statusLabel[d.status] || "–")}</span></div>
      <div>${escapeHtml(d.product || "Gerät")} · ${escapeHtml(d.app_name || "–")} · registriert ${date(d.registered_at)}</div></div>`).join("")
    || `<p class="hint">Noch keine Geräte.</p>`;
  return page("AppHub", `
    <h2>Offene Anfragen</h2>${pendingHtml}
    <h2>Neuer Einladungslink</h2>
    <form method="post" action="/admin/invite" class="card">
      <label for="app">App</label><select id="app" name="app">${appOptions}</select>
      <label for="note">Für wen / Notiz</label><input id="note" name="note" maxlength="80" placeholder="z. B. Michael">
      <label for="max">Höchstens Geräte (leer = unbegrenzt)</label><input id="max" name="max" type="number" min="1" max="20">
      <label for="days">Gültig (Tage, leer = unbegrenzt)</label><input id="days" name="days" type="number" min="1" max="365">
      <p><button type="submit">Link erstellen</button></p>
    </form>
    <h2 id="invites">Einladungen</h2>${invitesHtml}
    <h2>Geräte</h2>${devicesHtml}
    <form method="post" action="/admin/logout"><p><button class="secondary" type="submit">Abmelden</button></p></form>`);
}
