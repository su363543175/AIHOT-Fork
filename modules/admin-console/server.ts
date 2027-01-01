// Backend socket for the admin console module: admin identity from its own session table, its API
// routes, and the tables it owns.
import { defineServerModule } from "@aihot/backend/modules";
import { adminSession } from "./backend/auth.ts";
import { registerAdminConsole } from "./backend/http.ts";

export const adminConsoleServer = defineServerModule({
  name: "admin-console",
  admin: adminSession,
  http: registerAdminConsole,
  tables: {
    admin_console_admins: "core",
    admin_console_logins: "core",
    admin_console_login_failures: "core",
    admin_console_runtime_config: "core",
    admin_console_env_history: "core",
    admin_console_processes: "core",
  },
});
