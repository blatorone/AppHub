// Device registration with a personal invitation link (/i/<token>).
//
// GET  /i/<token>          form: name and reason (required)
// GET  /i/<token>/profile  the registration profile (Profile Service), carries name and reason
// POST /udid/callback      iOS sends the signed device attributes (UDID, model, iOS version)
// GET  /udid/done?c=…      confirmation page, opened by Safari after the callback
//
// The UDID is personal data: stored only in D1, never logged and never shown in full.

import { escapeHtml, page, sha256, REASONS } from "./html.js";
import { deviceCookie } from "./device.js";
import { sendPush } from "./push.js";

export const DEVICE_TYPES = { iphone: "iPhone", ipad: "iPad" };

const PROFILE_TTL_MS = 60 * 60 * 1000;

/** The invite behind a token, or a page explaining why it cannot be used. */
async function invite(env, token, checkLimit = false) {
  const row = token && await env.DB.prepare(
    `SELECT i.id, i.app_id, i.max_devices, i.expires_at, i.revoked, i.person, a.name AS app_name
     FROM invites i JOIN apps a ON a.id = i.app_id WHERE i.token_hash = ?`
  ).bind(await sha256(token)).first();
  if (!row || row.revoked || (row.expires_at && row.expires_at < Date.now())) {
    return { error: page("Link ungültig", "<p>Dieser Einladungslink ist ungültig, gesperrt oder abgelaufen. Bitte frage nach einem neuen Link.</p>", 403) };
  }
  if (checkLimit && row.max_devices) {
    const used = await env.DB.prepare("SELECT COUNT(DISTINCT udid) AS n FROM registrations WHERE invite_id = ?").bind(row.id).first();
    if ((used?.n ?? 0) >= row.max_devices) {
      return { error: page("Keine Geräte mehr frei", "<p>Mit diesem Link wurden schon alle erlaubten Geräte registriert. Bitte frage nach einem neuen Link.</p>", 403) };
    }
  }
  return { invite: row };
}

export async function registrationForm(env, token) {
  const { invite: row, error } = await invite(env, token);
  if (error) return error;
  const options = Object.entries(REASONS).map(([key, label]) => `<option value="${key}">${escapeHtml(label)}</option>`).join("");
  const devices = Object.entries(DEVICE_TYPES).map(([key, label]) =>
    `<label class="choice"><input type="radio" name="device" value="${key}" required> ${label}</label>`).join("");
  // Everyone enters their own name, also when a link was passed on (the admin sees who the link was for).
  const nameField = `<label for="name">Dein Name</label><input id="name" name="name" required maxlength="60" autocomplete="name">`;
  return page(`${row.app_name} – Gerät registrieren`, `
    <p><img class="appicon" src="/icons/${encodeURIComponent(row.app_id)}.png" alt="${escapeHtml(row.app_name)}" width="96" height="96"></p>
    <p>Damit ${escapeHtml(row.app_name)} auf diesem iPhone oder iPad installiert werden kann, meldet das Gerät einmal
    seine Gerätekennung (UDID). Danach prüft der Betreiber die Anfrage.</p>
    <form method="get" action="/i/${encodeURIComponent(token)}/profile">
      <label>Gerät</label>
      <div class="choices">${devices}</div>
      ${nameField}
      <label for="reason">Grund</label>
      <select id="reason" name="reason" required>${options}</select>
      <label for="text">Bemerkung (optional)</label>
      <input id="text" name="text" maxlength="200" placeholder="z. B. neues iPhone, altes Gerät verkauft">
      <p class="hint">Danach: <b>„Erlauben“</b> → <b>Einstellungen</b> → oben <b>„Profil geladen“</b> → <b>„Installieren“</b>.
      Das Profil bleibt nicht auf dem Gerät. Übermittelt werden nur Gerätekennung, Modell und iOS-Version.
      Nur in Safari öffnen.</p>
      <p><button type="submit">Weiter: Profil laden</button></p>
    </form>`);
}

export async function profile(request, env, token) {
  const { invite: row, error } = await invite(env, token);
  if (error) return error;
  const url = new URL(request.url);
  const name = (url.searchParams.get("name") || "").trim().slice(0, 60);
  const device = url.searchParams.get("device") || "";
  const reason = url.searchParams.get("reason") || "";
  const text = (url.searchParams.get("text") || "").trim().slice(0, 200) || null;
  if (!name || !(reason in REASONS) || !(device in DEVICE_TYPES)) return registrationForm(env, token);

  const challenge = crypto.randomUUID();
  await env.DB.prepare("DELETE FROM udid_requests WHERE created_at < ?").bind(Date.now() - PROFILE_TTL_MS).run();
  await env.DB.prepare(
    "INSERT INTO udid_requests (challenge, created_at, invite_id, name, reason, reason_text, device_type) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(challenge, Date.now(), row.id, name, reason, text, device).run();
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <dict>
    <key>URL</key>
    <string>${escapeHtml(`${url.origin}/udid/callback`)}</string>
    <key>DeviceAttributes</key>
    <array>
      <string>UDID</string>
      <string>PRODUCT</string>
      <string>VERSION</string>
    </array>
    <key>Challenge</key>
    <string>${challenge}</string>
  </dict>
  <key>PayloadOrganization</key>
  <string>AppHub</string>
  <key>PayloadDisplayName</key>
  <string>${escapeHtml(row.app_name)} – Geräteregistrierung</string>
  <key>PayloadDescription</key>
  <string>Meldet einmalig die Gerätekennung (UDID), damit die App für dieses Gerät freigegeben werden kann.</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
  <key>PayloadUUID</key>
  <string>${crypto.randomUUID().toUpperCase()}</string>
  <key>PayloadIdentifier</key>
  <string>dev.apphub.udid</string>
  <key>PayloadType</key>
  <string>Profile Service</string>
</dict>
</plist>`;
  return new Response(plist, {
    headers: {
      "Content-Type": "application/x-apple-aspen-config",
      "Content-Disposition": 'attachment; filename="AppHub.mobileconfig"',
      "Cache-Control": "no-store",
    },
  });
}

/** iOS posts a PKCS#7-signed plist; the plist itself is readable inside the signed data. */
export async function callback(request, env, ctx) {
  const url = new URL(request.url);
  const body = new TextDecoder("latin1").decode(await request.arrayBuffer());
  const start = body.indexOf("<?xml");
  const end = body.indexOf("</plist>");
  if (start < 0 || end < 0) return new Response("Ungültig", { status: 400 });
  const plist = body.slice(start, end + 8);
  const value = (key) => plist.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1];
  const udid = value("UDID");
  const challenge = value("CHALLENGE");
  if (!udid || !/^[0-9A-Fa-f-]{24,40}$/.test(udid) || !challenge) return new Response("Ungültig", { status: 400 });
  const pending = await env.DB.prepare(
    `SELECT r.created_at, r.udid, r.invite_id, r.name, r.reason, r.reason_text, r.device_type, i.app_id
     FROM udid_requests r JOIN invites i ON i.id = r.invite_id WHERE r.challenge = ?`
  ).bind(challenge).first();
  if (!pending || pending.udid || Date.now() - pending.created_at > PROFILE_TTL_MS) {
    return new Response("Abgelaufen", { status: 410 });
  }
  const product = value("PRODUCT") ?? null;
  const version = value("VERSION") ?? null;
  const now = Date.now();
  // A device already approved for this app is recognised again (e.g. after Safari data was cleared):
  // no new approval is needed. A new device counts against the devices the link allows.
  const latest = await env.DB.prepare(
    "SELECT status FROM registrations WHERE udid = ? AND app_id = ? ORDER BY created_at DESC LIMIT 1"
  ).bind(udid, pending.app_id).first();
  const known = latest?.status === "approved";
  if (!known) {
    const limit = await env.DB.prepare("SELECT max_devices FROM invites WHERE id = ?").bind(pending.invite_id).first();
    if (limit?.max_devices) {
      const used = await env.DB.prepare(
        "SELECT COUNT(DISTINCT udid) AS n FROM registrations WHERE invite_id = ? AND udid != ?"
      ).bind(pending.invite_id, udid).first();
      if ((used?.n ?? 0) >= limit.max_devices) {
        return new Response(null, { status: 301, headers: { Location: `${url.origin}/udid/done?c=${challenge}&full=1` } });
      }
    }
  }
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO devices (udid, product, version, name, registered_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(udid) DO UPDATE SET product = excluded.product, version = excluded.version, name = excluded.name`
    ).bind(udid, product, version, pending.name, now),
    env.DB.prepare(
      `INSERT INTO registrations (invite_id, app_id, udid, name, reason, reason_text, product, version, device_type, status, decided_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(pending.invite_id, pending.app_id, udid, pending.name, pending.reason, pending.reason_text, product, version, pending.device_type,
      known ? "approved" : "pending", known ? now : null, now),
    env.DB.prepare("UPDATE udid_requests SET udid = ? WHERE challenge = ?").bind(udid, challenge),
  ]);
  // Every new request reaches the admin app at once (a recognised device needs no decision).
  if (!known) {
    const device = DEVICE_TYPES[pending.device_type] || product || "Gerät";
    const created = await env.DB.prepare(
      "SELECT id FROM registrations WHERE udid = ? AND app_id = ? ORDER BY created_at DESC LIMIT 1"
    ).bind(udid, pending.app_id).first();
    ctx?.waitUntil(sendPush(env, "Neue Anfrage", `${pending.name} – ${device} · ${REASONS[pending.reason] || pending.reason}`, created?.id ?? null));
  }
  // iOS opens the redirect target in Safari.
  return new Response(null, { status: 301, headers: { Location: `${url.origin}/udid/done?c=${challenge}` } });
}

export async function done(env, challenge, full = false) {
  if (full) {
    return page("Keine Geräte mehr frei", "<p>Mit diesem Link wurden schon alle erlaubten Geräte registriert. Bitte frage nach einem neuen Link.</p>", 403);
  }
  const row = challenge && await env.DB.prepare(
    `SELECT r.name, r.udid, d.product, a.name AS app_name, i.app_id,
       (SELECT g.status FROM registrations g WHERE g.udid = r.udid AND g.app_id = i.app_id ORDER BY g.created_at DESC LIMIT 1) AS status
     FROM udid_requests r
     JOIN devices d ON d.udid = r.udid JOIN invites i ON i.id = r.invite_id JOIN apps a ON a.id = i.app_id
     WHERE r.challenge = ?`
  ).bind(challenge).first();
  if (!row) return page("Nicht gefunden", "<p>Diese Registrierung ist nicht bekannt.</p>", 404);
  // From now on this Safari knows the device: the link shows "Installieren" only here.
  const headers = { "Set-Cookie": await deviceCookie(env, row.udid) };
  if (row.status === "approved") {
    return page("Gerät erkannt", `
      <p>Danke, ${escapeHtml(row.name)}! Dieses Gerät${row.product ? ` (${escapeHtml(row.product)})` : ""} ist für
      ${escapeHtml(row.app_name)} schon freigegeben.</p>
      <p>Öffne jetzt wieder deinen Link – dort kannst du die App installieren.</p>`, 200, headers);
  }
  return page("Anfrage gesendet", `
    <p>Danke, ${escapeHtml(row.name)}! Dein Gerät${row.product ? ` (${escapeHtml(row.product)})` : ""} wurde für
    ${escapeHtml(row.app_name)} gemeldet.</p>
    <p>Der Betreiber prüft die Anfrage. Nach der Freigabe kannst du die App über deinen Link installieren.</p>`, 200, headers);
}
