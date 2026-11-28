// AppHub worker – first building block: device registration for iOS ad-hoc builds.
//
// GET  /udid?t=<invite>          page with the button to load the registration profile
// GET  /udid/profile?t=<invite>  the profile (Profile Service); iOS asks before it is used
// POST /udid/callback            iOS sends the signed device attributes (UDID, model, iOS version)
// GET  /udid/done?c=<challenge>  confirmation page, opened by Safari after the callback
//
// The UDID is personal data: it is stored only in D1, never logged and never shown in full.

const PROFILE_TTL_MS = 60 * 60 * 1000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/udid") return requireInvite(url, env) ?? registrationPage(url);
      if (url.pathname === "/udid/profile") return requireInvite(url, env) ?? (await profile(url, env));
      if (url.pathname === "/udid/callback" && request.method === "POST") return await callback(request, url, env);
      if (url.pathname === "/udid/done") return await done(url, env);
      if (url.pathname === "/") return page("AppHub", "<p>Private App-Verteilung.</p>");
      return new Response("Nicht gefunden", { status: 404 });
    } catch {
      return page("Fehler", "<p>Etwas ist schiefgelaufen. Bitte später erneut versuchen.</p>", 500);
    }
  },
};

/** The invite token protects the registration (constant-time comparison). */
function requireInvite(url, env) {
  const given = url.searchParams.get("t") || "";
  const expected = env.INVITE_TOKEN || "";
  if (!expected || !equal(given, expected)) {
    return page("Kein Zugang", "<p>Dieser Link ist ungültig oder abgelaufen.</p>", 403);
  }
  return null;
}

function equal(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function registrationPage(url) {
  const profileUrl = `/udid/profile?t=${encodeURIComponent(url.searchParams.get("t"))}`;
  return page("Gerät registrieren", `
    <p>Damit die App auf diesem iPhone oder iPad installiert werden kann, meldet das Gerät einmal seine
    Gerätekennung (UDID). Dafür lädt Safari ein kurzes Registrierungsprofil.</p>
    <ol>
      <li>Auf <b>„Profil laden“</b> tippen und <b>„Erlauben“</b> wählen.</li>
      <li><b>Einstellungen</b> öffnen → oben <b>„Profil geladen“</b> → <b>„Installieren“</b> und den Code eingeben.</li>
      <li>Das Gerät meldet sich, danach öffnet sich wieder Safari mit der Bestätigung.</li>
    </ol>
    <p class="hint">Das Profil wird dabei nicht dauerhaft installiert und ändert nichts am Gerät.
    Übermittelt werden nur Gerätekennung, Modell und iOS-Version.</p>
    <p><a class="button" href="${profileUrl}">Profil laden</a></p>`);
}

async function profile(url, env) {
  const challenge = crypto.randomUUID();
  await env.DB.prepare("DELETE FROM udid_requests WHERE created_at < ?").bind(Date.now() - PROFILE_TTL_MS).run();
  await env.DB.prepare("INSERT INTO udid_requests (challenge, created_at) VALUES (?, ?)").bind(challenge, Date.now()).run();
  const callback = `${url.origin}/udid/callback`;
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <dict>
    <key>URL</key>
    <string>${escapeXml(callback)}</string>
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
  <string>AppHub – Geräteregistrierung</string>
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
async function callback(request, url, env) {
  const body = new TextDecoder("latin1").decode(await request.arrayBuffer());
  const start = body.indexOf("<?xml");
  const end = body.indexOf("</plist>");
  if (start < 0 || end < 0) return new Response("Ungültig", { status: 400 });
  const plist = body.slice(start, end + 8);
  const value = (key) => plist.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1];
  const udid = value("UDID");
  const challenge = value("CHALLENGE");
  if (!udid || !/^[0-9A-Fa-f-]{24,40}$/.test(udid) || !challenge) return new Response("Ungültig", { status: 400 });
  const request_ = await env.DB.prepare("SELECT created_at, udid FROM udid_requests WHERE challenge = ?").bind(challenge).first();
  if (!request_ || request_.udid || Date.now() - request_.created_at > PROFILE_TTL_MS) {
    return new Response("Abgelaufen", { status: 410 });
  }
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO devices (udid, product, version, registered_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(udid) DO UPDATE SET product = excluded.product, version = excluded.version`
    ).bind(udid, value("PRODUCT") ?? null, value("VERSION") ?? null, Date.now()),
    env.DB.prepare("UPDATE udid_requests SET udid = ? WHERE challenge = ?").bind(udid, challenge),
  ]);
  // iOS opens the redirect target in Safari.
  return new Response(null, { status: 301, headers: { Location: `${url.origin}/udid/done?c=${challenge}` } });
}

async function done(url, env) {
  const challenge = url.searchParams.get("c") || "";
  const row = await env.DB.prepare(
    `SELECT d.product, d.version FROM udid_requests r JOIN devices d ON d.udid = r.udid WHERE r.challenge = ?`
  ).bind(challenge).first();
  if (!row) return page("Nicht gefunden", "<p>Diese Registrierung ist nicht bekannt.</p>", 404);
  return page("Gerät gemeldet", `
    <p>Danke! Das Gerät wurde gemeldet${row.product ? ` (${escapeXml(row.product)}${row.version ? `, iOS ${escapeXml(row.version)}` : ""})` : ""}.</p>
    <p>Sobald es freigegeben ist, kannst du die App über deinen Link installieren.</p>`);
}

function escapeXml(text) {
  return String(text).replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]);
}

function page(title, body, status = 200) {
  return new Response(`<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  body { font: 17px -apple-system, system-ui, sans-serif; margin: 0; padding: 24px; background: #111; color: #eee; line-height: 1.45; }
  main { max-width: 560px; margin: 0 auto; }
  h1 { font-size: 1.5rem; } .hint { color: #aaa; font-size: .9rem; }
  a.button { display: inline-block; background: #e50914; color: #fff; padding: 12px 22px; border-radius: 12px; text-decoration: none; font-weight: 600; }
</style></head>
<body><main><h1>${title}</h1>${body}</main></body></html>`, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}
