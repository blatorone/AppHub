// AppHub worker: invitations, device registration for iOS ad-hoc builds, installation, admin portal,
// the interface for the GitHub build workflows, update checks of the apps and push notifications.

import { page } from "./html.js";
import { callback, done, profile, registrationForm } from "./register.js";
import { handleAdmin } from "./admin.js";
import { handleCi } from "./ci.js";
import { approvedPage, deviceInstallPage, installFile } from "./install.js";
import { decide } from "./push.js";
import { receiveConsent } from "./consent.js";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
});

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      const invite = url.pathname.match(/^\/i\/([A-Za-z0-9_-]{16,64})(\/profile|\/new)?$/);
      if (invite && request.method === "GET") {
        if (invite[2] === "/profile") return await profile(request, env, invite[1]);
        // An approved link shows the installation; "/new" registers another device.
        if (!invite[2]) {
          const approved = await approvedPage(request, env, invite[1]);
          if (approved) return approved;
        }
        return await registrationForm(env, invite[1]);
      }
      const install = url.pathname.match(/^\/install\/(\d+)\/(\d+)\/(\d+)\/([0-9a-f]{64})\/(manifest\.plist|app\.ipa)$/);
      if (install && request.method === "GET") return await installFile(request, env, install.slice(1));
      // Update check of the apps: the newest version and build (nothing secret).
      const latest = url.pathname.match(/^\/api\/latest\/([a-z0-9-]+)$/);
      if (latest && request.method === "GET") {
        const build = await env.DB.prepare(
          "SELECT version, build FROM builds WHERE app_id = ? ORDER BY created_at DESC LIMIT 1"
        ).bind(latest[1]).first();
        return build ? json({ version: build.version, build: Number(build.build) }) : json({ error: "none" }, 404);
      }
      // All apps with their newest build (the update overview of the admin app).
      if (url.pathname === "/api/apps" && request.method === "GET") {
        const rows = await env.DB.prepare(
          `SELECT a.id, a.name, b.version, b.build, b.created_at FROM apps a
           JOIN builds b ON b.id = (SELECT id FROM builds WHERE app_id = a.id ORDER BY created_at DESC LIMIT 1)
           ORDER BY a.name`
        ).all();
        return json({ apps: rows.results.map((r) => ({ id: r.id, name: r.name, version: r.version, build: Number(r.build), date: r.created_at })) });
      }
      // Install the newest version on this device without the personal link (update button in the apps).
      const update = url.pathname.match(/^\/u\/([a-z0-9-]+)$/);
      if (update && request.method === "GET") return await deviceInstallPage(request, env, update[1]);
      // The buttons of a notification in the admin app (also on the Apple Watch).
      if (url.pathname === "/api/push/decide" && request.method === "POST") return await decide(request, env);
      // An app reports that the terms were accepted (shown in the admin area per device).
      if (url.pathname === "/api/consent" && request.method === "POST") return await receiveConsent(request, env);
      if (url.pathname === "/udid/callback" && request.method === "POST") return await callback(request, env, ctx);
      if (url.pathname === "/udid/done") return await done(env, url.searchParams.get("c"), url.searchParams.get("full") === "1");
      if (url.pathname.startsWith("/api/ci/")) return await handleCi(request, env, ctx);
      if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) return await handleAdmin(request, env);
      if (url.pathname === "/") return page("AppHub", "<p>Private App-Verteilung.</p>");
      return new Response("Nicht gefunden", { status: 404 });
    } catch {
      return page("Fehler", "<p>Etwas ist schiefgelaufen. Bitte später erneut versuchen.</p>", 500);
    }
  },
};
