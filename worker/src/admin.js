// Admin web portal (emergency access and, until the iPhone admin app exists, the main one).
//
// Login with ADMIN_PASSWORD (worker secret, set by the operator), session cookie signed with
// SESSION_KEY (secret), 12 hours. POST requests must come from this origin (CSRF). Five wrong
// passwords lock the client out for 15 minutes.

import { date, decryptLink, encryptLink, escapeHtml, page, randomToken, sha256, REASONS } from "./html.js";
import { installAddress, installNowPage } from "./install.js";
import { testPush } from "./push.js";

const VALIDITY_DAYS = [1, 3, 7, 14, 30];

/**
 * Expired links nobody used are deleted. Used links stay (with their encrypted copy), so the admin
 * can copy them again when someone lost theirs: the link is also the way to install and update.
 * Blocked links hide the copy button; deleting removes the link completely.
 */
async function cleanupInvites(env) {
  await env.DB.prepare(
    `DELETE FROM invites WHERE expires_at IS NOT NULL AND expires_at < ?
     AND NOT EXISTS (SELECT 1 FROM registrations r WHERE r.invite_id = invites.id)`
  ).bind(Date.now()).run();
}
import { DEVICE_TYPES } from "./register.js";

/** Names compared without case and spaces (a link passed on shows a different name). */
function sameName(a, b) {
  const clean = (text) => String(text).toLowerCase().replace(/\s+/g, "");
  return clean(a) === clean(b);
}

/** "iPhone" or "iPad" as chosen, with a warning when the reported model is something else. */
function deviceLabel(type, product) {
  const chosen = DEVICE_TYPES[type] || "Gerät";
  const mismatch = type && product && !product.toLowerCase().startsWith(type);
  return `${chosen}${product ? ` (${escapeHtml(product)})` : ""}${mismatch ? ` <span class="badge rejected">passt nicht zur Auswahl</span>` : ""}`;
}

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

  // The admin app reports its device token for push notifications (JSON, from the logged-in page).
  if (url.pathname === "/admin/push" && request.method === "POST") {
    const { token } = await request.json().catch(() => ({}));
    if (!/^[0-9a-f]{64,200}$/i.test(String(token || ""))) return new Response("Ungültig", { status: 400 });
    // A key for this device: with it the buttons of a notification (Freigeben/Ablehnen, also on the
    // Apple Watch) may decide a request without the portal. Only its hash is stored.
    const key = randomToken();
    await env.DB.prepare(
      "INSERT INTO push_tokens (token, created_at, key_hash) VALUES (?, ?, ?) ON CONFLICT(token) DO UPDATE SET key_hash = excluded.key_hash"
    ).bind(String(token).toLowerCase(), Date.now(), await sha256(`push:${key}`)).run();
    return new Response(JSON.stringify({ key }), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  }
  if (request.method === "POST") {
    const form = await request.formData();
    switch (url.pathname) {
      case "/admin/push/test": {
        const result = await testPush(env);
        return page("Push testen", `<p>${escapeHtml(result)}</p><p><a class="button secondary" href="/admin">Zurück</a></p>`);
      }
      case "/admin/logout":
        return redirect("/admin", { "Set-Cookie": `${COOKIE}=; Path=/admin; Max-Age=0; HttpOnly; Secure; SameSite=Strict` });
      case "/admin/invite":
        return createInvite(url, env, form);
      case "/admin/invite/state":
        await env.DB.prepare("UPDATE invites SET revoked = ? WHERE id = ?").bind(form.get("revoked") === "1" ? 1 : 0, Number(form.get("id"))).run();
        return redirect("/admin/invites");
      case "/admin/device": {
        // Name and device type of a device (rowid), also on its latest registration.
        const id = Number(form.get("id"));
        const name = String(form.get("name") || "").trim().slice(0, 60);
        const type = String(form.get("device") || "");
        if (name && type in DEVICE_TYPES) {
          await env.DB.batch([
            env.DB.prepare("UPDATE devices SET name = ? WHERE rowid = ?").bind(name, id),
            env.DB.prepare(
              `UPDATE registrations SET name = ?, device_type = ? WHERE id =
               (SELECT r.id FROM registrations r JOIN devices d ON d.udid = r.udid WHERE d.rowid = ? ORDER BY r.created_at DESC LIMIT 1)`
            ).bind(name, type, id),
          ]);
        }
        const back = String(form.get("app") || "");
        return redirect(/^[a-z0-9-]+$/.test(back) ? `/admin/devices/${back}` : "/admin/devices");
      }
      case "/admin/device/delete": {
        // Only before the device was registered at Apple: then nothing is used up there and it can go completely.
        const device = await env.DB.prepare("SELECT udid, apple_registered FROM devices WHERE rowid = ?").bind(Number(form.get("id"))).first();
        if (device && !device.apple_registered) {
          await env.DB.batch([
            env.DB.prepare("DELETE FROM registrations WHERE udid = ?").bind(device.udid),
            env.DB.prepare("DELETE FROM udid_requests WHERE udid = ?").bind(device.udid),
            env.DB.prepare("DELETE FROM devices WHERE udid = ?").bind(device.udid),
          ]);
        }
        return redirect("/admin/devices");
      }
      case "/admin/device/link":
        return deviceLink(url, env, Number(form.get("reg")));
      case "/admin/invite/person": {
        // For whom the link is (the admin's own label).
        const person = String(form.get("person") || "").trim().slice(0, 60);
        if (person) await env.DB.prepare("UPDATE invites SET person = ? WHERE id = ?").bind(person, Number(form.get("id"))).run();
        return redirect("/admin/invites");
      }
      case "/admin/invite/delete":
        // Unused links can be deleted; used ones are only blocked (the history stays).
        await env.DB.prepare(
          "DELETE FROM invites WHERE id = ? AND NOT EXISTS (SELECT 1 FROM registrations r WHERE r.invite_id = invites.id)"
        ).bind(Number(form.get("id"))).run();
        return redirect("/admin/invites");
      case "/admin/registration": {
        const status = form.get("status");
        if (status === "approved" || status === "rejected") {
          await env.DB.prepare("UPDATE registrations SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
            .bind(status, Date.now(), Number(form.get("id"))).run();
        }
        return redirect("/admin/requests");
      }
    }
    return new Response("Nicht gefunden", { status: 404 });
  }
  if (url.pathname === "/admin") return dashboard(env);
  if (url.pathname === "/admin/devices") return devicesPage(env);
  const appDevices = url.pathname.match(/^\/admin\/devices\/([a-z0-9-]+)$/);
  if (appDevices) return appDevicesPage(url, env, appDevices[1]);
  if (url.pathname === "/admin/new") return newInvitePage(env);
  if (url.pathname === "/admin/requests") return requestsPage(env);
  if (url.pathname === "/admin/invites") return invitesPage(url, env);
  // Installs the newest build of an app (the update button of the admin app).
  const installApp = url.pathname.match(/^\/admin\/install\/([a-z0-9-]+)$/);
  if (installApp) {
    const app = await env.DB.prepare("SELECT name FROM apps WHERE id = ?").bind(installApp[1]).first();
    const install = app && await installAddress(env, url.origin, 0, installApp[1]);
    if (!install) return page("Nicht gefunden", "<p>Es gibt noch keine Version zum Installieren.</p>", 404);
    return installNowPage(app.name, install.address, install.build);
  }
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

/**
 * A new installation link for an approved device (e.g. when the person lost theirs): the approval
 * moves to the new link, older duplicate entries of the same device for this app are removed, and
 * links that have nothing left are deleted. No new registration, no new place at Apple.
 */
async function deviceLink(url, env, registrationId) {
  const reg = await env.DB.prepare(
    "SELECT r.id, r.udid, r.app_id, r.name, r.invite_id, a.name AS app_name FROM registrations r JOIN apps a ON a.id = r.app_id WHERE r.id = ? AND r.status = 'approved'"
  ).bind(registrationId).first();
  if (!reg) return redirect("/admin/devices");
  const old = await env.DB.prepare("SELECT DISTINCT invite_id FROM registrations WHERE udid = ? AND app_id = ? AND invite_id IS NOT NULL")
    .bind(reg.udid, reg.app_id).all();
  const token = randomToken();
  const now = Date.now();
  const created = await env.DB.prepare(
    "INSERT INTO invites (token_hash, token_enc, app_id, person, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id"
  ).bind(await sha256(token), await encryptLink(env, token), reg.app_id, reg.name, now + 30 * 86_400_000, now).first();
  await env.DB.batch([
    env.DB.prepare("UPDATE registrations SET invite_id = ? WHERE id = ?").bind(created.id, reg.id),
    env.DB.prepare("DELETE FROM registrations WHERE udid = ? AND app_id = ? AND id <> ?").bind(reg.udid, reg.app_id, reg.id),
    ...old.results.map((o) => env.DB.prepare(
      "DELETE FROM invites WHERE id = ? AND NOT EXISTS (SELECT 1 FROM registrations r WHERE r.invite_id = invites.id)"
    ).bind(o.invite_id)),
  ]);
  const link = `${url.origin}/i/${token}`;
  return page("Installationslink erstellt", `
    <p>${escapeHtml(reg.app_name)}-Link für <b>${escapeHtml(reg.name)}</b>. Das Gerät ist schon freigegeben: Wer den Link in Safari
    auf diesem Gerät öffnet, sieht direkt „${escapeHtml(reg.app_name)} installieren“. Unter „Einladungen“ kannst du ihn jederzeit wieder kopieren.</p>
    <p class="link">${escapeHtml(link)}</p>
    <p><button type="button" data-link="${escapeHtml(link)}" onclick="copyLink(this)">Kopieren</button>
    <a class="button secondary" href="/admin/devices">Zurück</a></p>`);
}

async function createInvite(url, env, form) {
  const app = String(form.get("app") || "");
  const exists = await env.DB.prepare("SELECT name FROM apps WHERE id = ?").bind(app).first();
  if (!exists) return redirect("/admin");
  // For whom the link is (required); the person still enters their own name when registering.
  const person = String(form.get("person") || "").trim().slice(0, 60);
  if (!person) return redirect("/admin");
  const days = VALIDITY_DAYS.includes(Number(form.get("days"))) ? Number(form.get("days")) : 7;
  const token = randomToken();
  await env.DB.prepare(
    "INSERT INTO invites (token_hash, token_enc, app_id, person, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(await sha256(token), await encryptLink(env, token), app, person, Date.now() + days * 86_400_000, Date.now()).run();
  const link = `${url.origin}/i/${token}`;
  return page("Einladungslink erstellt", `
    <p>${escapeHtml(exists.name)}-Link für <b>${escapeHtml(person)}</b>. Wer ihn öffnet, trägt trotzdem den eigenen Namen ein;
    weicht er ab, siehst du das bei der Anfrage. Der Link wird <b>nur jetzt</b> angezeigt –
    kopieren und verschicken. Gespeichert wird nur eine Prüfsumme; geht er verloren, einfach einen neuen erstellen.</p>
    <p class="link" id="link">${escapeHtml(link)}</p>
    <p><button type="button" data-link="${escapeHtml(link)}" onclick="copyLink(this)">Kopieren</button>
    <a class="button secondary" href="/admin">Zurück</a></p>
    <p class="hint">Der Empfänger öffnet den Link in Safari auf dem iPhone oder iPad, gibt Namen und Grund an und
    wählt iPhone oder iPad und registriert das Gerät. Die Anfrage erscheint dann unter „Anfragen“.</p>`);
}

/** Page for a new invitation: app, for whom, validity. */
async function newInvitePage(env) {
  const apps = await env.DB.prepare("SELECT id, name FROM apps ORDER BY name").all();
  const options = apps.results.map((a) =>
    `<option value="${escapeHtml(a.id)}"${a.id === "streamwatch" ? " selected" : ""}>${escapeHtml(a.name)}</option>`).join("");
  return page("Neuer Einladungslink", `
    <form method="post" action="/admin/invite" class="card">
      <label for="app">App</label><select id="app" name="app">${options}</select>
      <label for="person">Für wen ist der Link?</label><input id="person" name="person" required maxlength="60" placeholder="Name">
      <label for="days">Gültig</label><select id="days" name="days">${VALIDITY_DAYS.map((d) =>
        `<option value="${d}"${d === 7 ? " selected" : ""}>${d === 1 ? "1 Tag" : `${d} Tage`}</option>`).join("")}</select>
      <p class="hint">Jeder Link ist für eine Person. Läuft er unbenutzt ab, wird er automatisch gelöscht.</p>
      <p><button type="submit">Link erstellen</button> <a class="button secondary" href="/admin">Zurück</a></p>
    </form>`);
}

/** Open registration requests with approve/reject. */
async function requestsPage(env) {
  const pending = await env.DB.prepare(
    `SELECT r.id, r.name, r.reason, r.reason_text, r.product, r.version, r.device_type, r.created_at, a.name AS app_name, i.person,
            (SELECT COUNT(*) FROM registrations o WHERE o.udid = r.udid AND o.id <> r.id) AS earlier
     FROM registrations r JOIN apps a ON a.id = r.app_id LEFT JOIN invites i ON i.id = r.invite_id
     WHERE r.status = 'pending' ORDER BY r.created_at`
  ).all();
  const decision = (id, status, label, cls = "") =>
    `<form class="inline" method="post" action="/admin/registration"><input type="hidden" name="id" value="${id}"><input type="hidden" name="status" value="${status}"><button class="${cls}" type="submit">${label}</button></form>`;
  const cards = pending.results.length ? pending.results.map((r) => `
    <div class="card">
      <div class="row"><b>${escapeHtml(r.name)}</b><span class="badge pending">offen</span></div>
      <div>${escapeHtml(r.app_name)} · ${deviceLabel(r.device_type, r.product)}</div>
      <div>Link für: <b>${escapeHtml(r.person || "–")}</b>${r.person && sameName(r.person, r.name) ? "" : ` <span class="badge rejected">anderer Name als auf dem Link – weitergegeben?</span>`}</div>
      <div>Grund: ${escapeHtml(REASONS[r.reason] || r.reason)}${r.reason_text ? ` – ${escapeHtml(r.reason_text)}` : ""}</div>
      <div class="hint">${date(r.created_at)}${r.earlier ? ` · Gerät schon ${r.earlier}× bekannt` : " · neues Gerät"}</div>
      <p>${decision(r.id, "approved", "Freigeben")} ${decision(r.id, "rejected", "Ablehnen", "secondary")}</p>
      <p class="hint">Nach der Freigabe wird die App für dieses Gerät signiert (kommt mit dem nächsten Ausbau).</p>
    </div>`).join("") : `<p class="hint">Keine offenen Anfragen.</p>`;
  const counts = await env.DB.prepare(
    `SELECT SUM(status = 'pending') AS pending, SUM(status = 'approved') AS approved, SUM(status = 'rejected') AS rejected FROM registrations`
  ).first();
  return page("Anfragen", `${stats([["Offen", counts?.pending], ["Freigegeben", counts?.approved], ["Abgelehnt", counts?.rejected]])}
    ${cards}<p><a class="button secondary" href="/admin">Zurück</a></p>`);
}

/** Sent invitations with copy, block, delete and rename. */
// An invitation is "open" while nobody of it is approved yet: unused, or its request still waits.
const OPEN_INVITE = `NOT EXISTS (SELECT 1 FROM registrations r WHERE r.invite_id = i.id AND r.status = 'approved')`;

/** Open invitations (valid, not used or not yet approved), blocked ones folded below. */
async function invitesPage(url, env) {
  await cleanupInvites(env);
  const now = Date.now();
  const invites = await env.DB.prepare(
    `SELECT i.id, i.person, i.note, i.token_enc, i.expires_at, i.revoked, i.created_at, a.name AS app_name,
            (SELECT COUNT(*) FROM registrations r WHERE r.invite_id = i.id AND r.status = 'pending') AS waiting,
            (SELECT COUNT(*) FROM registrations r WHERE r.invite_id = i.id) AS used
     FROM invites i JOIN apps a ON a.id = i.app_id WHERE ${OPEN_INVITE} ORDER BY i.created_at DESC LIMIT 100`
  ).all();
  const links = new Map(await Promise.all(invites.results.map(async (i) => [i.id, await decryptLink(env, i.token_enc)])));
  const card = (i) => {
    const token = links.get(i.id);
    const copy = token && !i.revoked ? `<button type="button" data-link="${url.origin}/i/${token}" onclick="copyLink(this)">Link kopieren</button>` : "";
    const expired = i.expires_at && i.expires_at < now;
    const state = i.revoked ? ["revoked", "gesperrt"] : expired ? ["revoked", "abgelaufen"] : i.waiting ? ["pending", "Anfrage offen"] : ["approved", "noch nicht benutzt"];
    return `<div class="card">
      <div class="row"><b>Für: ${escapeHtml(i.person || i.note || "–")}</b><span class="badge ${state[0]}">${state[1]}</span></div>
      <div>${escapeHtml(i.app_name)} · erstellt ${date(i.created_at)}${i.expires_at ? ` · gültig bis ${date(i.expires_at)}` : ""}</div>
      <p>${copy} <form class="inline" method="post" action="/admin/invite/state"><input type="hidden" name="id" value="${i.id}"><input type="hidden" name="revoked" value="${i.revoked ? 0 : 1}">
      <button class="secondary" type="submit">${i.revoked ? "Wieder freigeben" : "Sperren"}</button></form>
      ${i.used ? "" : `<form class="inline" method="post" action="/admin/invite/delete" onsubmit="return confirm('Link löschen?')"><input type="hidden" name="id" value="${i.id}"><button class="secondary" type="submit">Löschen</button></form>`}</p>
      <details><summary>Name ändern</summary>
        <form method="post" action="/admin/invite/person"><input type="hidden" name="id" value="${i.id}">
          <label>Für wen</label><input name="person" required maxlength="60" value="${escapeHtml(i.person || i.note || "")}">
          <p><button type="submit">Speichern</button></p></form>
      </details>
    </div>`;
  };
  const active = invites.results.filter((i) => !i.revoked);
  const blocked = invites.results.filter((i) => i.revoked);
  return page("Einladungen", `${stats([
    ["Noch nicht benutzt", active.filter((i) => !i.used && !(i.expires_at && i.expires_at < now)).length],
    ["Anfrage offen", active.filter((i) => i.waiting).length], ["Gesperrt", blocked.length],
  ])}<p class="hint">Hier stehen nur offene Links. Nach der Freigabe findest du den Link beim Gerät unter „Geräte“.</p>
    ${active.map(card).join("") || `<p class="hint">Keine offenen Einladungen.</p>`}
    ${blocked.length ? `<details><summary>Gesperrte Links (${blocked.length})</summary>${blocked.map(card).join("")}</details>` : ""}
    <p><a class="button secondary" href="/admin">Zurück</a></p>`);
}

/** A row of numbers at the top of a page ("Offen 2 · Freigegeben 5 …"). */
function stats(entries) {
  return `<p class="stats">${entries.map(([label, value]) => `<span class="stat">${escapeHtml(label)} <b>${value ?? 0}</b></span>`).join("")}</p>`;
}

/** Approved devices per app (latest request of a device for an app decides). */
const APPROVED_DEVICES = `FROM registrations r JOIN devices d ON d.udid = r.udid
  WHERE r.status = 'approved' AND r.id = (SELECT o.id FROM registrations o WHERE o.udid = r.udid AND o.app_id = r.app_id ORDER BY o.created_at DESC LIMIT 1)`;

/** Devices: the Apple quota and one button per app with its approved devices. */
async function devicesPage(env) {
  const [apps, counts, quota] = await Promise.all([
    env.DB.prepare("SELECT id, name FROM apps ORDER BY name DESC").all(),
    env.DB.prepare(`SELECT r.app_id, COUNT(*) AS n ${APPROVED_DEVICES} GROUP BY r.app_id`).all(),
    env.DB.prepare("SELECT family, used, updated_at FROM apple_quota").all(),
  ]);
  const count = Object.fromEntries(counts.results.map((c) => [c.app_id, c.n]));
  const used = Object.fromEntries(quota.results.map((q) => [q.family, q.used]));
  const updated = Math.max(0, ...quota.results.map((q) => q.updated_at));
  const buttons = apps.results.map((a) =>
    `<a class="button secondary counter" href="/admin/devices/${encodeURIComponent(a.id)}">${escapeHtml(a.name)}${count[a.id] ? `<span class="count">${count[a.id]}</span>` : ""}</a>`).join("");
  return page("Geräte", `<p class="actions menu">${buttons}</p>
    <h2>Apple-Kontingent</h2>${stats([
      ["iPhone frei", 100 - (used.iphone ?? 0)], ["iPad frei", 100 - (used.ipad ?? 0)], ["Mac frei", 100 - (used.mac ?? 0)],
    ])}<p class="hint">${updated ? `Stand ${date(updated)} (vom letzten Signier-Lauf). ` : "Die Zahlen kommen mit dem ersten Signier-Lauf. "}
    Je 100 pro Gerätefamilie und Mitgliedsjahr; ein entferntes Gerät gibt seinen Platz erst beim Wechsel des Mitgliedsjahres frei.</p>
    <p><a class="button secondary" href="/admin">Zurück</a></p>`);
}

/** The approved devices of one app: name, device, UDID, the personal link, installation state. */
async function appDevicesPage(url, env, appId) {
  const app = await env.DB.prepare("SELECT id, name FROM apps WHERE id = ?").bind(appId).first();
  if (!app) return redirect("/admin/devices");
  const [rows, latest, unmatched] = await Promise.all([
    env.DB.prepare(
      `SELECT d.rowid AS id, d.udid, d.name, d.product, d.apple_registered, r.id AS reg_id, r.device_type, r.decided_at, r.created_at,
              i.token_enc, i.last_install_at, i.last_install_build, i.revoked,
              (SELECT MAX(c.accepted_at) FROM consents c WHERE c.udid = d.udid AND c.app_id = r.app_id) AS consent_at
       ${APPROVED_DEVICES} AND r.app_id = ? ORDER BY d.name COLLATE NOCASE`.replace("FROM registrations r JOIN devices d ON d.udid = r.udid",
        "FROM registrations r JOIN devices d ON d.udid = r.udid LEFT JOIN invites i ON i.id = r.invite_id")
    ).bind(appId).all(),
    env.DB.prepare("SELECT version, build FROM builds WHERE app_id = ? ORDER BY created_at DESC LIMIT 1").bind(appId).first(),
    // Acceptances that could not be matched to one device (e.g. two devices of the same model).
    env.DB.prepare("SELECT model, version, build, accepted_at FROM consents WHERE app_id = ? AND udid IS NULL ORDER BY accepted_at DESC").bind(appId).all(),
  ]);
  const cards = await Promise.all(rows.results.map(async (d) => {
    const token = await decryptLink(env, d.token_enc);
    const copy = token && !d.revoked
      ? `<button type="button" data-link="${url.origin}/i/${token}" onclick="copyLink(this)">Link kopieren</button>`
      : `<span class="hint">Kein kopierbarer Link – „Installationslink neu“ erstellt einen.</span>`;
    const current = latest && d.last_install_build === latest.build;
    const installed = d.last_install_at
      ? (current
        ? `<span class="badge approved" title="installiert ${date(d.last_install_at)}">aktuell · Build ${escapeHtml(d.last_install_build)}</span>`
        : `<span class="badge pending" title="installiert ${date(d.last_install_at)}">Build ${escapeHtml(d.last_install_build)} installiert · Update auf Build ${escapeHtml(latest?.build ?? "?")}</span>`)
      : `<span class="badge">noch nicht installiert</span>`;
    const terms = d.consent_at
      ? `<span class="badge approved">Nutzungsbedingungen bestätigt ${date(d.consent_at)}</span>`
      : `<span class="badge pending">Nutzungsbedingungen noch nicht bestätigt</span>`;
    return `<div class="card"><div class="row"><b>${escapeHtml(d.name || "ohne Namen")}</b>${installed}</div>
      <div class="row">${terms}</div>
      <div>${deviceLabel(d.device_type, d.product)} · freigegeben ${date(d.decided_at || d.created_at)}${d.apple_registered ? "" : " · noch nicht bei Apple"}</div>
      <p>${copy}</p>
      <details><summary>UDID</summary><p class="link">${escapeHtml(d.udid)}</p></details>
      <details><summary>Bearbeiten</summary>
        <form method="post" action="/admin/device"><input type="hidden" name="id" value="${d.id}"><input type="hidden" name="app" value="${escapeHtml(app.id)}">
          <label>Name</label><input name="name" required maxlength="60" value="${escapeHtml(d.name || "")}">
          <label>Gerät</label><select name="device">${Object.entries(DEVICE_TYPES).map(([key, label]) =>
            `<option value="${key}"${(d.device_type || (d.product?.toLowerCase().startsWith("ipad") ? "ipad" : "iphone")) === key ? " selected" : ""}>${label}</option>`).join("")}</select>
          <p><button type="submit">Speichern</button></p>
        </form>
        <form method="post" action="/admin/device/link" onsubmit="return confirm('Neuen Installationslink erstellen? Der bisherige Link funktioniert danach für dieses Gerät nicht mehr.')"><input type="hidden" name="reg" value="${d.reg_id}"><p><button type="submit" class="secondary">Installationslink neu</button></p></form>
        ${d.apple_registered ? "" : `<form method="post" action="/admin/device/delete" onsubmit="return confirm('Gerät und alle seine Anfragen ganz löschen?')"><input type="hidden" name="id" value="${d.id}"><p><button class="secondary" type="submit">Löschen</button></p></form>`}
      </details></div>`;
  }));
  const installedCount = rows.results.filter((d) => d.last_install_at).length;
  return page(`${app.name} – Geräte`, `${stats([
      ["Freigegeben", rows.results.length], ["Installiert", installedCount], ["Noch nicht installiert", rows.results.length - installedCount],
      ["Bedingungen bestätigt", rows.results.filter((d) => d.consent_at).length],
    ])}${latest ? `<p class="hint">Aktuelle Version: ${escapeHtml(latest.version)} (Build ${escapeHtml(latest.build)})</p>` : ""}
    ${cards.join("") || `<p class="hint">Noch keine freigegebenen Geräte.</p>`}
    ${unmatched.results.length ? `<h2>Bestätigt, Gerät nicht eindeutig</h2>${unmatched.results.map((c) =>
      `<div class="card"><div>${escapeHtml(c.model || "unbekanntes Gerät")} · Version ${escapeHtml(c.version || "?")} (Build ${escapeHtml(c.build || "?")})</div>
      <div class="hint">bestätigt ${date(c.accepted_at)} – mehrere freigegebene Geräte haben dieses Modell</div></div>`).join("")}` : ""}
    <p><a class="button secondary" href="/admin/devices">Zurück</a></p>`);
}

async function dashboard(env) {
  await cleanupInvites(env);
  const [open, invites, devices] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS n FROM registrations WHERE status = 'pending'").first(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM invites i WHERE i.revoked = 0 AND ${OPEN_INVITE}`).first(),
    env.DB.prepare(`SELECT COUNT(DISTINCT r.udid) AS n ${APPROVED_DEVICES}`).first(),
  ]);
  const button = (href, label, count, cls = "secondary") =>
    `<a class="button ${cls} counter" href="${href}">${label}${count ? `<span class="count">${count}</span>` : ""}</a>`;
  return page("AppHub", `
    <p class="actions menu">${button("/admin/new", "Neuer Einladungslink", 0, "")}
      ${button("/admin/requests", "Anfragen", open?.n)}
      ${button("/admin/invites", "Einladungen", invites?.n)}
      ${button("/admin/devices", "Geräte", devices?.n)}</p>
    <form method="post" action="/admin/push/test"><p><button class="secondary" type="submit">Push testen</button></p></form>
    <form method="post" action="/admin/logout"><p><button class="secondary" type="submit">Abmelden</button></p></form>`);
}
