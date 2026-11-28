// Page layout shared by the public and the admin pages (dark, readable on the phone).

export function escapeHtml(text) {
  return String(text ?? "").replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[c]);
}

export function page(title, body, status = 200, headers = {}) {
  return new Response(`<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: dark; }
  body { font: 17px -apple-system, system-ui, sans-serif; margin: 0; padding: 20px; background: #111; color: #eee; line-height: 1.45; }
  main { max-width: 640px; margin: 0 auto; }
  h1 { font-size: 1.5rem; } h2 { font-size: 1.15rem; margin-top: 28px; }
  .hint { color: #aaa; font-size: .9rem; }
  a { color: #ff6b73; }
  a.button, button { display: inline-block; background: #e50914; color: #fff; padding: 11px 20px; border: 0; border-radius: 12px;
    text-decoration: none; font: inherit; font-weight: 600; cursor: pointer; }
  button.secondary, a.secondary { background: #333; }
  label { display: block; margin: 14px 0 4px; font-weight: 600; }
  input, select, textarea { width: 100%; box-sizing: border-box; padding: 11px; border-radius: 10px; border: 1px solid #444;
    background: #1c1c1c; color: #eee; font: inherit; }
  .card { background: #1c1c1c; border: 1px solid #2c2c2c; border-radius: 14px; padding: 14px; margin: 10px 0; }
  .row { display: flex; gap: 10px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
  .badge { font-size: .8rem; padding: 2px 8px; border-radius: 8px; background: #333; }
  .badge.pending { background: #7a5200; } .badge.approved { background: #1d6b3b; } .badge.rejected, .badge.revoked { background: #6b1d1d; }
  .link { word-break: break-all; background: #000; padding: 12px; border-radius: 10px; font-family: ui-monospace, monospace; }
  form.inline { display: inline; }
  .choices { display: flex; gap: 10px; } label.choice { flex: 1; margin: 0; padding: 12px; border: 1px solid #444; border-radius: 10px; background: #1c1c1c; font-weight: 600; }
  label.choice input { width: auto; }
  p.actions { display: flex; gap: 10px; flex-wrap: wrap; }
  a.counter { position: relative; }
  .count { position: absolute; top: -8px; right: -8px; min-width: 22px; height: 22px; padding: 0 6px; box-sizing: border-box;
    border-radius: 11px; background: #e50914; color: #fff; font-size: .8rem; line-height: 22px; text-align: center; }
  /* Start page: the four sections as large buttons, one under the other on the phone. */
  p.menu { flex-direction: column; gap: 14px; } p.menu a.button { text-align: center; padding: 16px 20px; }
  p.stats { display: flex; gap: 8px; flex-wrap: wrap; }
  .stat { background: #1c1c1c; border: 1px solid #2c2c2c; border-radius: 10px; padding: 6px 10px; font-size: .9rem; }
  .stat b { margin-left: 4px; }
  img.appicon { border-radius: 22%; box-shadow: 0 6px 20px rgba(0,0,0,.5); display: block; }
</style>
<script>
  // Copy a link; where the browser refuses the clipboard, show it to select and copy by hand.
  function copyLink(button) {
    const link = button.dataset.link;
    const fallback = () => window.prompt("Link zum Kopieren:", link);
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(link).then(() => { button.textContent = "Kopiert"; }, fallback);
    } else fallback();
  }
</script></head>
<body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "same-origin", ...headers },
  });
}

export function date(ms) {
  if (!ms) return "–";
  return new Date(ms).toLocaleString("de-DE", { timeZone: "Europe/Berlin", dateStyle: "medium", timeStyle: "short" });
}

/** SHA-256 as hex, for invite tokens (only the hash is stored). */
export async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** A random URL-safe token (22 characters from 16 bytes). */
export function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export const REASONS = {
  first: "Erstinstallation",
  change: "Gerätewechsel",
  additional: "Zusätzliches Gerät",
  again: "Erneute Registrierung",
  other: "Sonstiges",
};

/** AES-GCM key from the LINK_KEY secret, for links the admin may copy again. */
async function linkKey(env) {
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(env.LINK_KEY || ""));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

const toBase64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

export async function encryptLink(env, token) {
  if (!env.LINK_KEY) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await linkKey(env), new TextEncoder().encode(token));
  return `${toBase64(iv)}.${toBase64(data)}`;
}

export async function decryptLink(env, value) {
  if (!env.LINK_KEY || !value) return null;
  try {
    const [iv, data] = value.split(".");
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(iv) }, await linkKey(env), fromBase64(data));
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}
