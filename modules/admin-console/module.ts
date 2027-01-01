// The site's back office: sign-in page (outside the admin shell), source management and runtime env
// configuration under /admin/*, and the API routes under /api/modules/admin-console/*.
import { defineModule } from "@aihot/contracts/modules";

export const adminConsoleModule = defineModule({
  name: "admin-console",
  pages: [
    // Standalone sign-in page: served under /admin so shared caches treat it as private, without the admin shell.
    { path: "admin/login", file: "web/login.tsx", bare: true },
    { path: "sources", file: "web/sources.tsx", admin: true, nav: "信源" },
    { path: "sources/:id", file: "web/source.tsx", admin: true, nav: "信源详情" },
    { path: "settings/env", file: "web/env.tsx", admin: true, nav: "环境配置" },
    { path: "admins", file: "web/admins.tsx", admin: true, nav: "管理员" },
  ],
  apiPaths: [/^\/api\/modules\/admin-console(?:\/|$)/],
});
