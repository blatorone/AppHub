// Installation over the personal invitation link (/i/<token>).
//
// Once a registration of the link is approved, the link shows "App installieren" (also after its
// validity for new registrations ended; a blocked link shows nothing). iOS installs ad-hoc apps
// with itms-services and a manifest; both the manifest and the IPA use signed URLs valid for one
// hour, because the iOS installer does not send browser cookies.
//
// GET /install/<invite>/<build>/<expires>/<signature>/manifest.plist
// GET /install/<invite>/<build>/<expires>/<signature>/app.ipa

import { escapeHtml, page, sha256 } from "./html.js";
import { DEVICE_TYPES } from "./register.js";
import { deviceFromRequest, deviceId } from "./device.js";

const INSTALL_URL_MS = 60 * 60 * 1000;

async function sign(env, text) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(`install:${env.LINK_KEY}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The personal page of an approved link, or null when the link has nothing approved yet. */
export async function approvedPage(request, env, token) {
  const invite = await env.DB.prepare(
    `SELECT i.id, i.app_id, i.revoked, i.expires_at, a.name AS app_name FROM invites i JOIN apps a ON a.id = i.app_id WHERE i.token_hash = ?`
  ).bind(await sha256(token)).first();
  if (!invite || invite.revoked) return null;
  const approved = await env.DB.prepare(
    `SELECT r.name, r.device_type, r.product, r.udid FROM registrations r WHERE r.invite_id = ? AND r.status = 'approved'
     AND r.id = (SELECT o.id FROM registrations o WHERE o.udid = r.udid AND o.app_id = r.app_id ORDER BY o.created_at DESC LIMIT 1)`
  ).bind(invite.id).all();
  if (!approved.results.length) return null;
  // Only on a device this browser knows (cookie from its registration) the app can be installed:
  // an ad-hoc app does not install on other devices, and every device used appears under Geräte.
  const me = await deviceFromRequest(request, env);
  let mine = null;
  if (me) for (const r of approved.results) if (await deviceId(r.udid) === me) mine = r;
  const build = await env.DB.prepare(
    "SELECT id, version, build, expires_at FROM builds WHERE app_id = ? ORDER BY created_at DESC LIMIT 1"
  ).bind(invite.app_id).first();
  const url = new URL(request.url);
  const icon = `<img class="appicon" src="/icons/${encodeURIComponent(invite.app_id)}.png" alt="${escapeHtml(invite.app_name)}" width="96" height="96">`;
  let action = `<p>${icon}</p><p>Freigegeben. Die App wird gerade vorbereitet – bitte später noch einmal diesen Link öffnen.</p>`;
  if (build) {
    const expires = Date.now() + INSTALL_URL_MS;
    const path = `${invite.id}/${build.id}/${expires}`;
    const manifest = `${url.origin}/install/${path}/${await sign(env, path)}/manifest.plist`;
    const install = `itms-services://?action=download-manifest&amp;url=${encodeURIComponent(manifest)}`;
    // The icon installs too, so it is clear which app this is.
    action = `<p><a href="${install}">${icon}</a></p>
      <p><a class="button" href="${install}">${escapeHtml(invite.app_name)} installieren</a></p>
      <p class="hint">Version ${escapeHtml(build.version)} (${escapeHtml(build.build)})${build.expires_at ? ` · läuft ab am ${new Date(build.expires_at).toLocaleDateString("de-DE")}` : ""}.
      Nach dem Tippen fragt iOS „Installieren?“. Die App erscheint dann auf dem Home-Bildschirm. Nur in Safari öffnen.
      Eine vorhandene Version wird ersetzt, die Daten bleiben erhalten.</p>`;
  }
  const devices = approved.results.map((r) => `<li>${escapeHtml(r.name)} – ${escapeHtml(DEVICE_TYPES[r.device_type] || r.product || "Gerät")}</li>`).join("");
  if (!mine) {
    let waiting = false;
    if (me) {
      const pending = await env.DB.prepare("SELECT udid FROM registrations WHERE invite_id = ? AND status = 'pending'").bind(invite.id).all();
      for (const r of pending.results) if (await deviceId(r.udid) === me) waiting = true;
    }
    const text = waiting
      ? `<p>Die Anfrage für dieses Gerät wartet noch auf die Freigabe. Danach kannst du hier installieren.</p>`
      : `<p>Dieses Gerät ist für ${escapeHtml(invite.app_name)} noch nicht registriert – oder Safari kennt es nicht mehr.</p>
        <p><a class="button" href="/i/${encodeURIComponent(token)}/new">Dieses Gerät registrieren</a></p>
        <p class="hint">Ist das Gerät schon freigegeben, wird es dabei sofort wiedererkannt – ohne neue Freigabe. Nur in Safari öffnen.</p>`;
    return page(invite.app_name, `<p>${icon}</p>${text}<p>Freigegebene Geräte:</p><ul>${devices}</ul>`);
  }
  const more = invite.expires_at && invite.expires_at < Date.now()
    ? "" : `<p class="hint"><a href="/i/${encodeURIComponent(token)}/new">Weiteres Gerät registrieren</a></p>`;
  return page(invite.app_name, `${action}<p>Freigegebene Geräte:</p><ul>${devices}</ul>${more}`);
}

export async function installFile(request, env, parts) {
  const [inviteId, buildId, expires, signature, file] = parts;
  const path = `${inviteId}/${buildId}/${expires}`;
  if (Number(expires) < Date.now() || signature !== await sign(env, path)) return new Response("Abgelaufen", { status: 403 });
  const row = await env.DB.prepare(
    `SELECT b.r2_key, b.bundle_id, b.version, b.build, a.name AS app_name, i.revoked FROM builds b
     JOIN apps a ON a.id = b.app_id JOIN invites i ON i.id = ? AND i.app_id = b.app_id WHERE b.id = ?`
  ).bind(Number(inviteId), Number(buildId)).first();
  if (!row || row.revoked) return new Response("Nicht gefunden", { status: 404 });
  const url = new URL(request.url);
  if (file === "manifest.plist") {
    const ipa = `${url.origin}/install/${path}/${signature}/app.ipa`;
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>items</key>
  <array>
    <dict>
      <key>assets</key>
      <array>
        <dict>
          <key>kind</key><string>software-package</string>
          <key>url</key><string>${escapeHtml(ipa)}</string>
        </dict>
      </array>
      <key>metadata</key>
      <dict>
        <key>bundle-identifier</key><string>${escapeHtml(row.bundle_id)}</string>
        <key>bundle-version</key><string>${escapeHtml(row.version)}</string>
        <key>kind</key><string>software</string>
        <key>title</key><string>${escapeHtml(row.app_name)}</string>
      </dict>
    </dict>
  </array>
</dict>
</plist>`;
    return new Response(plist, { headers: { "Content-Type": "application/xml", "Cache-Control": "no-store" } });
  }
  if (file === "app.ipa") {
    const object = await env.FILES.get(row.r2_key);
    if (!object) return new Response("Nicht gefunden", { status: 404 });
    // Shown with the device in the admin ("installiert … · Build …").
    await env.DB.prepare("UPDATE invites SET last_install_at = ?, last_install_build = ? WHERE id = ?")
      .bind(Date.now(), row.build, Number(inviteId)).run();
    return new Response(object.body, {
      headers: { "Content-Type": "application/octet-stream", "Content-Length": String(object.size), "Cache-Control": "no-store" },
    });
  }
  return new Response("Nicht gefunden", { status: 404 });
}
