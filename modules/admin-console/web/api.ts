// Same-origin HTTP client for the admin console pages (reads in loaders use adminPageGet; mutations
// and client-side reads use these helpers).
export const ADMIN_API = "/api/modules/admin-console";

export class AdminApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;
  constructor(status: number, detail: string, code = "", body: unknown = null) {
    super(detail);
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

async function parse<T>(res: Response): Promise<T> {
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const record = body && typeof body === "object" ? body as { detail?: unknown; code?: unknown } : {};
    throw new AdminApiError(res.status, typeof record.detail === "string" ? record.detail : `请求失败（${res.status}）`, typeof record.code === "string" ? record.code : "", body);
  }
  return body as T;
}

export async function apiRead<T>(path: string): Promise<T> {
  const res = await fetch(ADMIN_API + path, { credentials: "same-origin", headers: { accept: "application/json" } });
  return parse<T>(res);
}

export async function apiWrite<T>(method: "POST" | "PUT" | "PATCH", path: string, body?: unknown): Promise<T> {
  const res = await fetch(ADMIN_API + path, {
    method,
    credentials: "same-origin",
    headers: { accept: "application/json", "content-type": "application/json", "x-admin-request": "admin-console" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return parse<T>(res);
}

/** Other modules' admin API paths (full address, e.g. /api/modules/wxfeed/resolve) use the same session and write headers. */
export async function apiModuleWrite<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { accept: "application/json", "content-type": "application/json", "x-admin-request": "admin-console" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return parse<T>(res);
}
