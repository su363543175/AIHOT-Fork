// The backend of the site's modules, installed by the api and the worker when they start (site/modules/index.ts).
import type { ServerModule } from "@aihot/backend/modules";
import { adminConsoleServer } from "@aihot/admin-console/server";
import { wxfeedServer } from "@aihot/wxfeed/server";

export const SERVER_MODULES: readonly ServerModule[] = [
  adminConsoleServer,
  wxfeedServer,
];
