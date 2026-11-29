// Page layout shared by the public and the admin pages (dark, readable on the phone).

export function escapeHtml(text) {
  return String(text ?? "").replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&#39;" })[c]);
}

export function page(title, body, status = 200, headers = {}) {
  return new Response(`<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(title)}</title>
<style>
  :root {
    color-scheme: dark;
    --accent: linear-gradient(135deg, #3b82f6 0%, #8b5cf6 50%, #ec4899 100%);
    --text: #f2f3f7; --muted: #a3a7b7; --line: rgba(255,255,255,.09);
    --glass: rgba(255,255,255,.055); --glass-strong: rgba(255,255,255,.09);
  }
  * { box-sizing: border-box; }
  body { font: 17px/1.5 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif; margin: 0;
    padding: max(20px, env(safe-area-inset-top)) 18px 40px; color: var(--text); min-height: 100vh;
    background: radial-gradient(1200px 600px at 10% -10%, rgba(59,130,246,.28), transparent 60%),
      radial-gradient(900px 500px at 110% 10%, rgba(236,72,153,.22), transparent 60%),
      radial-gradient(800px 600px at 50% 120%, rgba(139,92,246,.25), transparent 60%), #0b0c12; background-attachment: fixed; }
  main { max-width: 660px; margin: 0 auto; }
  h1 { font-size: 1.75rem; font-weight: 750; letter-spacing: -.02em; margin: 8px 0 18px;
    background: var(--accent); -webkit-background-clip: text; background-clip: text; color: transparent; }
  h2 { font-size: 1.12rem; font-weight: 700; margin: 30px 0 10px; letter-spacing: -.01em; }
  p { margin: 10px 0; }
  .hint { color: var(--muted); font-size: .9rem; }
  a { color: #a5b4fc; text-decoration: none; } a:hover { text-decoration: underline; }
  a.button, button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; background: var(--accent);
    color: #fff; padding: 12px 22px; border: 0; border-radius: 14px; text-decoration: none; font: inherit; font-weight: 650;
    cursor: pointer; box-shadow: 0 8px 24px rgba(139,92,246,.35); transition: transform .12s ease, box-shadow .12s ease, filter .12s ease; }
  a.button:hover, button:hover { filter: brightness(1.08); box-shadow: 0 10px 30px rgba(139,92,246,.5); text-decoration: none; }
  a.button:active, button:active { transform: scale(.98); }
  button.secondary, a.secondary { background: var(--glass-strong); box-shadow: none; border: 1px solid var(--line); }
  a:focus-visible, button:focus-visible, input:focus, select:focus, textarea:focus { outline: 2px solid #8b5cf6; outline-offset: 2px; }
  label { display: block; margin: 16px 0 6px; font-weight: 650; font-size: .95rem; }
  input, select, textarea { width: 100%; padding: 12px 14px; border-radius: 12px; border: 1px solid var(--line);
    background: rgba(0,0,0,.35); color: var(--text); font: inherit; }
  .card { background: var(--glass); border: 1px solid var(--line); border-radius: 18px; padding: 16px; margin: 12px 0;
    backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); box-shadow: 0 10px 30px rgba(0,0,0,.25); }
  .row { display: flex; gap: 10px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
  .badge { font-size: .78rem; font-weight: 650; padding: 3px 10px; border-radius: 999px; background: var(--glass-strong); }
  .badge.pending { background: rgba(245,158,11,.2); color: #fbbf24; } .badge.approved { background: rgba(34,197,94,.18); color: #4ade80; }
  .badge.rejected, .badge.revoked { background: rgba(239,68,68,.18); color: #f87171; }
  .link { word-break: break-all; background: rgba(0,0,0,.45); border: 1px solid var(--line); padding: 12px 14px; border-radius: 12px;
    font-family: ui-monospace, "SF Mono", monospace; font-size: .88rem; }
  form.inline { display: inline; }
  .choices { display: flex; gap: 10px; }
  label.choice { flex: 1; margin: 0; padding: 14px; border: 1px solid var(--line); border-radius: 14px; background: var(--glass);
    font-weight: 650; display: flex; align-items: center; gap: 10px; cursor: pointer; transition: border-color .12s ease, background .12s ease; }
  label.choice:has(input:checked) { border-color: #8b5cf6; background: rgba(139,92,246,.16); }
  label.choice input { width: auto; accent-color: #8b5cf6; }
  ul { padding-left: 0; list-style: none; } ul li { background: var(--glass); border: 1px solid var(--line); border-radius: 12px; padding: 10px 14px; margin: 8px 0; }
  p.actions { display: flex; gap: 10px; flex-wrap: wrap; }
  a.counter { position: relative; }
  .count { position: absolute; top: -8px; right: -8px; min-width: 22px; height: 22px; padding: 0 6px; border-radius: 11px;
    background: #ef4444; color: #fff; font-size: .78rem; line-height: 22px; text-align: center; box-shadow: 0 2px 8px rgba(239,68,68,.5); }
  /* Start page: the sections as large buttons, one under the other on the phone. */
  p.menu { flex-direction: column; gap: 14px; } p.menu a.button { padding: 18px 20px; font-size: 1.05rem; }
  p.stats { display: flex; gap: 8px; flex-wrap: wrap; }
  .stat { background: var(--glass); border: 1px solid var(--line); border-radius: 12px; padding: 8px 12px; font-size: .9rem; }
  .stat b { margin-left: 4px; }
  img.appicon { border-radius: 22.5%; box-shadow: 0 12px 34px rgba(139,92,246,.45), 0 0 0 1px rgba(255,255,255,.08); display: block; }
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
