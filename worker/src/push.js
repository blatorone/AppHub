// Push notifications to the AppHub admin app (APNs, token auth with the .p8 key).
//
// Secrets (Cloudflare, set by the operator): APNS_KEY_P8 (the whole .p8 text), APNS_KEY_ID, APPLE_TEAM_ID.
// The admin app sends its device token after login (POST /admin/push). Ad-hoc builds use the
// production APNs environment.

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
export async function sendPush(env, title, body) {
  if (!pushConfigured(env)) return;
  const tokens = await env.DB.prepare("SELECT token FROM push_tokens").all();
  if (!tokens.results.length) return;
  const jwt = await providerToken(env);
  const payload = JSON.stringify({ aps: { alert: { title, body }, sound: "default", badge: 1 } });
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
