// Which device opens a link: after the registration Safari keeps a signed cookie with a hash of the
// device's UDID (never the UDID itself). The personal link shows "Installieren" only on a device it
// knows, so every device that is used appears under Geräte; others are asked to register first.

import { sha256 } from "./html.js";

const COOKIE = "ah_device";
const YEAR_S = 365 * 24 * 60 * 60;

async function hmac(env, text) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(`device:${env.LINK_KEY}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The id of a device in the cookie: a hash of its UDID. */
export async function deviceId(udid) {
  return sha256(`udid:${String(udid).toUpperCase()}`);
}

/** Set-Cookie value that marks this browser as the device with [udid]. */
export async function deviceCookie(env, udid) {
  const id = await deviceId(udid);
  return `${COOKIE}=${id}.${await hmac(env, id)}; Path=/; Max-Age=${YEAR_S}; Secure; HttpOnly; SameSite=Lax`;
}

/** The device id from the request's cookie when its signature is valid, else null. */
export async function deviceFromRequest(request, env) {
  const cookie = request.headers.get("Cookie") || "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{64})\\.([0-9a-f]{64})`));
  if (!match) return null;
  return match[2] === await hmac(env, match[1]) ? match[1] : null;
}
