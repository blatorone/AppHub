// Push notifications to the AppHub admin app (APNs, token auth with the .p8 key).
//
// Secrets (Cloudflare, set by the operator): APNS_KEY_P8 (the whole .p8 text), APNS_KEY_ID, APPLE_TEAM_ID.
// The admin app sends its device token after login (POST /admin/push). Ad-hoc builds use the
// production APNs environment.

import { sha256 } from "./html.js";

const TOPIC = "com.blatorone.apphub";
let cachedJwt = null;
let cachedAt = 0;

function base64url(bytes) {
  let text = "";
  for (const b of new Uint8Array(bytes)) text += String.fromCharCode(b);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function providerToken(env) {
  // Apple accepts a token for up to an hour; it is renewed after 50 minutes.
  if (cachedJwt && Date.now() - cachedAt < 50 * 60 * 1000) return cachedJwt;
  const pem = String(env.APNS_KEY_P8).replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const header = base64url(new TextEncoder().encode(JSON.stringify({ alg: "ES256", kid: env.APNS_KEY_ID })));
  const claims = base64url(new TextEncoder().encode(JSON.stringify({ iss: env.APPLE_TEAM_ID, iat: Math.floor(Date.now() / 1000) })));
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(`${header}.${claims}`));
  cachedJwt = `${header}.${claims}.${base64url(signature)}`;
  cachedAt = Date.now();
  return cachedJwt;
}

export function pushConfigured(env) {
  return Boolean(env.APNS_KEY_P8 && env.APNS_KEY_ID && env.APPLE_TEAM_ID);
}

/** Sends [title]/[body] to every registered admin device; tokens Apple no longer knows are removed. */
export async function sendPush(env, title, body, registrationId = null, extra = {}) {
  if (!pushConfigured(env)) return;
  const tokens = await env.DB.prepare("SELECT token FROM push_tokens").all();
  if (!tokens.results.length) return;
  const jwt = await providerToken(env);
  // A request carries its id and the category with the buttons Freigeben/Ablehnen.
  const payload = JSON.stringify({
    aps: { alert: { title, body }, sound: "default", badge: 1, ...(registrationId ? { category: "REQUEST" } : {}) },
    ...(registrationId ? { registration: registrationId } : {}),
    ...extra,
  });
  for (const { token } of tokens.results) {
    try {
      const response = await fetch(`https://api.push.apple.com/3/device/${token}`, {
        method: "POST",
        headers: {
          authorization: `bearer ${jwt}`, "apns-topic": TOPIC, "apns-push-type": "alert", "apns-priority": "10",
          "content-type": "application/json",
        },
        body: payload,
      });
      if (response.status === 410 || response.status === 400) {
        const reason = (await response.json().catch(() => ({}))).reason;
        if (response.status === 410 || reason === "BadDeviceToken") {
          await env.DB.prepare("DELETE FROM push_tokens WHERE token = ?").bind(token).run();
        }
      }
    } catch {
      // The next request tries again.
    }
  }
}

/**
 * POST /api/push/decide { token, key, id, status }: a button of a notification approves or rejects
 * request [id]. Allowed with the key the admin app got for its device token.
 */
export async function decide(request, env) {
  const { token, key, id, status } = await request.json().catch(() => ({}));
  if (!token || !key || !Number.isInteger(Number(id)) || (status !== "approved" && status !== "rejected")) {
    return new Response("Ungültig", { status: 400 });
  }
  const row = await env.DB.prepare("SELECT key_hash FROM push_tokens WHERE token = ?").bind(String(token).toLowerCase()).first();
  if (!row?.key_hash || row.key_hash !== await sha256(`push:${key}`)) return new Response("Nicht erlaubt", { status: 403 });
  const result = await env.DB.prepare("UPDATE registrations SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'")
    .bind(status, Date.now(), Number(id)).run();
  return new Response(result.meta?.changes ? "ok" : "schon entschieden");
}

/**
 * "Push testen" in the admin portal: whether Apple accepts the key, and a test message to every
 * registered admin app. Returns a readable result.
 */
export async function testPush(env) {
  if (!pushConfigured(env)) return "Die Push-Schlüssel (APNS_KEY_P8, APNS_KEY_ID, APPLE_TEAM_ID) fehlen im Server.";
  let jwt;
  try {
    jwt = await providerToken(env);
  } catch {
    return "Der Schlüssel APNS_KEY_P8 lässt sich nicht lesen – bitte den kompletten Text der .p8-Datei eintragen.";
  }
  // A made-up device: Apple answers BadDeviceToken when the key is right, InvalidProviderToken when not.
  const probe = await fetch(`https://api.push.apple.com/3/device/${"0".repeat(64)}`, {
    method: "POST",
    headers: { authorization: `bearer ${jwt}`, "apns-topic": TOPIC, "apns-push-type": "alert", "content-type": "application/json" },
    body: JSON.stringify({ aps: { alert: "Test" } }),
  });
  const reason = (await probe.json().catch(() => ({}))).reason || `HTTP ${probe.status}`;
  if (reason !== "BadDeviceToken") {
    return `Apple nimmt den Schlüssel nicht an (${reason}). Prüfe Key-ID, Team-ID und ob es der APNs-Schlüssel ist.`;
  }
  const tokens = await env.DB.prepare("SELECT COUNT(*) AS n FROM push_tokens").first();
  if (!tokens?.n) return "Der Schlüssel ist richtig. Es ist aber noch keine AppHub-App angemeldet: AppHub 0.2.1 öffnen, Mitteilungen erlauben und anmelden.";
  await sendPush(env, "AppHub", "Test: Push-Mitteilungen funktionieren.");
  return `Der Schlüssel ist richtig. Eine Test-Mitteilung ging an ${tokens.n} Gerät(e).`;
}
