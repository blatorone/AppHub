// AppHub worker: invitations, device registration for iOS ad-hoc builds, installation, admin portal,
// and the interface for the GitHub build workflows.

import { page } from "./html.js";
import { callback, done, profile, registrationForm } from "./register.js";
import { handleAdmin } from "./admin.js";
import { handleCi } from "./ci.js";
import { approvedPage, installFile } from "./install.js";

export default {
  async fetch(request, env) {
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
      if (url.pathname === "/udid/callback" && request.method === "POST") return await callback(request, env);
      if (url.pathname === "/udid/done") return await done(env, url.searchParams.get("c"), url.searchParams.get("full") === "1");
      if (url.pathname.startsWith("/api/ci/")) return await handleCi(request, env);
      if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) return await handleAdmin(request, env);
      if (url.pathname === "/") return page("AppHub", "<p>Private App-Verteilung.</p>");
      return new Response("Nicht gefunden", { status: 404 });
    } catch {
      return page("Fehler", "<p>Etwas ist schiefgelaufen. Bitte später erneut versuchen.</p>", 500);
    }
  },
};
