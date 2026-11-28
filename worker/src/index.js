// AppHub worker: invitations, device registration for iOS ad-hoc builds, admin portal.
// Next: approval → Apple device registration and signing, installation links (itms-services).

import { page } from "./html.js";
import { callback, done, profile, registrationForm } from "./register.js";
import { handleAdmin } from "./admin.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      const invite = url.pathname.match(/^\/i\/([A-Za-z0-9_-]{16,64})(\/profile)?$/);
      if (invite && request.method === "GET") {
        return invite[2] ? await profile(request, env, invite[1]) : await registrationForm(env, invite[1]);
      }
      if (url.pathname === "/udid/callback" && request.method === "POST") return await callback(request, env);
      if (url.pathname === "/udid/done") return await done(env, url.searchParams.get("c"));
      if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) return await handleAdmin(request, env);
      if (url.pathname === "/") return page("AppHub", "<p>Private App-Verteilung.</p>");
      return new Response("Nicht gefunden", { status: 404 });
    } catch {
      return page("Fehler", "<p>Etwas ist schiefgelaufen. Bitte später erneut versuchen.</p>", 500);
    }
  },
};
