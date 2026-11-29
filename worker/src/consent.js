const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
});

const APPROVED = "FROM registrations r JOIN devices d ON d.udid = r.udid WHERE r.status = 'approved'";

/**
 * An app reports that the terms were accepted on this installation (no portal data, no names).
 * The device is the approved device of this app with the same model, if there is exactly one.
 */
export async function receiveConsent(request, env) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ error: "invalid" }, 400);
  const text = (value, max) => String(value ?? "").slice(0, max);
  const app = text(body.app, 40);
  const vendor = text(body.vendor, 64);
  const terms = Number(body.terms);
  if (!/^[a-z0-9-]+$/.test(app) || !/^[0-9A-Fa-f-]{36}$/.test(vendor) || !Number.isInteger(terms) || terms < 1) {
    return json({ error: "invalid" }, 400);
  }
  const known = await env.DB.prepare("SELECT id FROM apps WHERE id = ?").bind(app).first();
  if (!known) return json({ error: "unknown app" }, 404);
  const model = text(body.model, 40);
  const now = Date.now();
  const acceptedSeconds = Number(body.accepted_at);
  const acceptedAt = Number.isFinite(acceptedSeconds) && acceptedSeconds > 0 ? Math.min(acceptedSeconds * 1000, now) : now;
  const matches = model
    ? await env.DB.prepare(`SELECT DISTINCT d.udid ${APPROVED} AND r.app_id = ? AND d.product = ?`).bind(app, model).all()
    : { results: [] };
  const udid = matches.results.length === 1 ? matches.results[0].udid : null;
  await env.DB.prepare(
    `INSERT INTO consents (app_id, vendor, terms, accepted_at, received_at, version, build, model, system, language, udid)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(app_id, vendor) DO UPDATE SET terms = excluded.terms, accepted_at = excluded.accepted_at,
       received_at = excluded.received_at, version = excluded.version, build = excluded.build, model = excluded.model,
       system = excluded.system, language = excluded.language, udid = COALESCE(excluded.udid, consents.udid)`
  ).bind(app, vendor, terms, acceptedAt, now, text(body.version, 20), text(body.build, 20), model,
    text(body.system, 20), text(body.language, 12), udid).run();
  return json({ ok: true });
}
