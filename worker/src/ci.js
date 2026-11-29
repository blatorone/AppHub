// Interface for the GitHub build workflows (Authorization: Bearer <CI_TOKEN>).
//
// GET  /api/ci/devices?app=<id>             approved devices of an app: [{ udid, name, type }]
// POST /api/ci/devices/registered            { udids: [...] } – now registered at Apple
// POST /api/ci/quota                         { iphone, ipad, mac, … } – devices registered at Apple per family
// PUT  /api/ci/upload?app=&version=&build=&bundle=&expires=   body: the signed IPA → R2, recorded as build
//
// Only the newest three builds per app are kept (files and rows).

import { sendPush } from "./push.js";

const KEEP_BUILDS = 3;

function authorized(request, env) {
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!env.CI_TOKEN || token.length !== env.CI_TOKEN.length) return false;
  let diff = 0;
  for (let i = 0; i < token.length; i++) diff |= token.charCodeAt(i) ^ env.CI_TOKEN.charCodeAt(i);
  return diff === 0;
}

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
});

export async function handleCi(request, env, ctx) {
  if (!authorized(request, env)) return json({ error: "unauthorized" }, 401);
  const url = new URL(request.url);

  if (url.pathname === "/api/ci/devices" && request.method === "GET") {
    const app = url.searchParams.get("app") || "";
    const rows = await env.DB.prepare(
      `SELECT d.udid, d.name, r.device_type AS type FROM registrations r JOIN devices d ON d.udid = r.udid
       WHERE r.app_id = ? AND r.id = (SELECT o.id FROM registrations o WHERE o.udid = r.udid AND o.app_id = r.app_id ORDER BY o.created_at DESC LIMIT 1)
         AND r.status = 'approved'`
    ).bind(app).all();
    return json({ devices: rows.results });
  }

  if (url.pathname === "/api/ci/devices/registered" && request.method === "POST") {
    const { udids } = await request.json();
    if (!Array.isArray(udids)) return json({ error: "udids" }, 400);
    await env.DB.batch(udids.slice(0, 500).map((udid) =>
      env.DB.prepare("UPDATE devices SET apple_registered = 1 WHERE udid = ?").bind(String(udid))));
    return json({ ok: true });
  }

  if (url.pathname === "/api/ci/quota" && request.method === "POST") {
    // { iphone: 3, ipad: 1, mac: 0, ... } – devices registered at Apple per family.
    const counts = await request.json();
    const families = ["iphone", "ipad", "mac", "watch", "tv", "vision"];
    await env.DB.batch(families.filter((f) => Number.isInteger(counts[f])).map((f) =>
      env.DB.prepare("INSERT INTO apple_quota (family, used, updated_at) VALUES (?, ?, ?) ON CONFLICT(family) DO UPDATE SET used = excluded.used, updated_at = excluded.updated_at")
        .bind(f, counts[f], Date.now())));
    return json({ ok: true });
  }

  if (url.pathname === "/api/ci/upload" && request.method === "PUT") {
    const app = url.searchParams.get("app") || "";
    const version = url.searchParams.get("version") || "";
    const build = url.searchParams.get("build") || "";
    const bundle = url.searchParams.get("bundle") || "";
    const expires = Number(url.searchParams.get("expires")) || null;
    const exists = await env.DB.prepare("SELECT id FROM apps WHERE id = ?").bind(app).first();
    if (!exists || !/^[0-9.]+$/.test(version) || !/^[0-9]+$/.test(build) || !/^[A-Za-z0-9.-]+$/.test(bundle)) {
      return json({ error: "parameters" }, 400);
    }
    const key = `${app}/ios/${version}-${build}.ipa`;
    const stored = await env.FILES.put(key, request.body, { httpMetadata: { contentType: "application/octet-stream" } });
    await env.DB.prepare(
      "INSERT INTO builds (app_id, bundle_id, version, build, r2_key, size, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(app, bundle, version, build, key, stored?.size ?? null, expires, Date.now()).run();
    // Keep the newest builds only.
    const old = await env.DB.prepare(
      "SELECT id, r2_key FROM builds WHERE app_id = ? ORDER BY created_at DESC LIMIT -1 OFFSET ?"
    ).bind(app, KEEP_BUILDS).all();
    for (const row of old.results) {
      await env.FILES.delete(row.r2_key);
      await env.DB.prepare("DELETE FROM builds WHERE id = ?").bind(row.id).run();
    }
    // Every new build reaches the admin app at once (tapping it opens the update overview).
    const name = (await env.DB.prepare("SELECT name FROM apps WHERE id = ?").bind(app).first())?.name || app;
    ctx?.waitUntil(sendPush(env, "Update verfügbar", `${name} ${version} (${build}) ist bereit zum Installieren.`, null, { update: app }));
    return json({ ok: true, key, size: stored?.size ?? null });
  }

  return json({ error: "not found" }, 404);
}
