// HTTP routes for the admin console module: admin sign-in, runtime env configuration (view, save,
// history, rollback) and source management reusing packages/backend/src/admin/sources.ts. Every
// response is private and noindex; writes also require the custom request header and same-origin
// Origin/Referer.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ZodError, z } from "zod";
import { REPLACEABLE_SOURCE_KINDS } from "@aihot/contracts/admin";
import { SELECTION } from "@aihot/industry/selection";
import { Conflict } from "@aihot/backend/audit";
import { config } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { maskAuditValue, maskConfigSecrets, restoreMaskedSecrets } from "@aihot/backend/lib/secret-mask";
import { serverModules, type Previewer } from "@aihot/backend/modules";
import { envHistory, envViewModel, EnvError, rollbackEnv, saveEnv } from "@aihot/backend/runtime-config-store";
import { adminSourceDefaults, createSource, fetchNow, listSources, previewSource, previewStoredSource, sourceDetail, updateSource } from "@aihot/backend/admin/sources";
import { supportedConfigKeys, UnsupportedConfig } from "@aihot/backend/sources/config-keys";
import { useLabels } from "@aihot/backend/sources/uses";
import { FetchError, type SourceRow } from "@aihot/backend/sources/types";
import { changeAdminPassword, createAdmin, listAdmins, login, logout, requireAdmin } from "./auth.ts";

const PREFIX = "/api/modules/admin-console";

const LoginBody = z.object({ username: z.string().max(200), password: z.string().max(500) }).strict();
const AdminCreateBody = z.object({ username: z.string().max(200), password: z.string().max(500) }).strict();
const AdminPasswordBody = z.object({ password: z.string().max(500) }).strict();
const PreviewBody = z.object({ id: z.string().max(100).optional(), kind: z.string().min(1).max(40), config: z.record(z.string(), z.unknown()) }).strict();
const PatchBody = z.object({ patch: z.unknown(), version: z.string().min(1), reason: z.string().max(500).optional() }).strict();
const EnvPutBody = z.object({
  version: z.number().int().nonnegative(),
  reason: z.string().max(500).optional(),
  changes: z.record(z.string(), z.object({ value: z.string().optional(), clear: z.boolean().optional() }).strict()),
}).strict();
const EnvRollbackBody = z.object({ version: z.number().int().nonnegative(), historyId: z.number().int().positive(), reason: z.string().max(500).optional() }).strict();

function privateHeaders(reply: FastifyReply): void {
  reply.header("Cache-Control", "private, no-store").header("X-Robots-Tag", "noindex, nofollow");
}

function sendJson(reply: FastifyReply, status: number, body: unknown) {
  privateHeaders(reply);
  return reply.code(status).type("application/json; charset=utf-8").send(JSON.stringify(body));
}

const PROBLEM_TITLES: Record<number, string> = { 400: "Bad request", 401: "Unauthorized", 403: "Forbidden", 404: "Not found", 409: "Conflict", 429: "Too many requests", 503: "Temporarily unavailable" };

function sendProblem(reply: FastifyReply, status: number, code: string, detail: string, extra?: Record<string, unknown>, retryAfter?: number) {
  privateHeaders(reply);
  if (retryAfter !== undefined) reply.header("Retry-After", String(retryAfter));
  return reply.code(status).type("application/problem+json; charset=utf-8").send(JSON.stringify({
    type: `/problems/${code.replace(/_/g, "-")}`, title: PROBLEM_TITLES[status] ?? "Error", status, code, detail, ...(extra ?? {}),
  }));
}

function clientIp(req: FastifyRequest): string {
  const real = req.headers["x-real-ip"];
  if (typeof real === "string" && real.trim()) return real.trim().slice(0, 100);
  const forwarded = req.headers["x-forwarded-for"];
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (first && first.trim()) return first.split(",")[0]!.trim().slice(0, 100);
  return (req.ip || req.socket.remoteAddress || "unknown").slice(0, 100);
}

function sameOrigin(value: string, req: FastifyRequest): boolean {
  try {
    const url = new URL(value);
    const site = new URL(config.siteUrl);
    if (url.protocol === site.protocol && url.host === site.host) return true;
    const host = req.headers.host;
    return !!host && url.host === host;
  } catch {
    return false;
  }
}

/** CSRF / cross-site write check: custom header plus same-origin Origin or Referer. */
function writeRequestProblem(req: FastifyRequest): string | null {
  if (req.headers["x-admin-request"] !== "admin-console") return "缺少必要的请求头";
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  if (typeof origin === "string") return sameOrigin(origin, req) ? null : "请求来源不被允许";
  if (typeof referer === "string") return sameOrigin(referer, req) ? null : "请求来源不被允许";
  return "请求来源不被允许";
}

async function guard(req: FastifyRequest, reply: FastifyReply, write = false): Promise<Previewer | null> {
  const principal = await requireAdmin(req);
  if (!principal) {
    sendProblem(reply, 401, "unauthorized", "需要管理员登录");
    return null;
  }
  if (write) {
    const problem = writeRequestProblem(req);
    if (problem) {
      sendProblem(reply, 403, "forbidden", problem);
      return null;
    }
  }
  return principal;
}

function errorResponse(reply: FastifyReply, error: unknown) {
  if (error instanceof ZodError) {
    const detail = error.issues.map((issue) => `${issue.path.join(".") || "请求"}: ${issue.message}`).join("; ").slice(0, 400);
    return sendProblem(reply, 400, "invalid_request", detail);
  }
  if (error instanceof EnvError) {
    const code = error.statusCode === 404 ? "not_found" : error.statusCode === 409 ? "conflict" : error.statusCode === 503 ? "temporarily_unavailable" : "invalid_request";
    return sendProblem(reply, error.statusCode, code, error.message);
  }
  if (error instanceof UnsupportedConfig) return sendProblem(reply, 400, "unsupported_config", error.message);
  if (error instanceof Conflict) return sendProblem(reply, 409, "conflict", error.message);
  if (error instanceof FetchError) return sendProblem(reply, 502, "preview_failed", error.message);
  const coded = error as { statusCode?: number; code?: string; message?: string };
  if (typeof coded.statusCode === "number" && coded.statusCode >= 400 && coded.statusCode < 500) {
    return sendProblem(reply, coded.statusCode, coded.statusCode === 404 ? "not_found" : "invalid_request", coded.message ?? "请求失败");
  }
  if (coded.code && new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "57P01", "08006", "08001"]).has(coded.code)) {
    return sendProblem(reply, 503, "temporarily_unavailable", "数据库暂时不可用，请稍后再试；已填内容不会丢失");
  }
  if (error instanceof Error && error.message.startsWith("preview is not available")) {
    return sendProblem(reply, 400, "preview_unavailable", "该类型信源不支持预览抓取");
  }
  console.error(JSON.stringify({ level: "error", msg: "admin-console api error", err: error instanceof Error ? error.message : String(error) }));
  return sendProblem(reply, 500, "internal_error", error instanceof Error ? error.message.slice(0, 300) : "服务暂时不可用");
}

type Handler = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown> | unknown;

function wrap(handler: Handler) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    privateHeaders(reply);
    try {
      return await handler(req, reply);
    } catch (error) {
      return errorResponse(reply, error);
    }
  };
}

function queryString(value: unknown, max = 200): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
}

function maskDetail(detail: NonNullable<Awaited<ReturnType<typeof sourceDetail>>>) {
  return {
    ...detail,
    source: { ...detail.source, config: maskConfigSecrets(detail.source.config) },
    history: detail.history.map((entry) => ({
      ...entry,
      before: maskAuditValue(entry.before),
      after: maskAuditValue(entry.after),
    })),
  };
}

export function registerAdminConsole(app: FastifyInstance): void {
  app.post(`${PREFIX}/auth/login`, wrap(async (req, reply) => {
    const problem = writeRequestProblem(req);
    if (problem) return sendProblem(reply, 403, "forbidden", problem);
    const body = LoginBody.parse(req.body ?? {});
    const result = await login(body, clientIp(req));
    if (!result.ok) {
      const code = result.status === 429 ? "rate_limited" : result.status === 503 ? "temporarily_unavailable" : result.status === 400 ? "invalid_request" : "invalid_credentials";
      return sendProblem(reply, result.status, code, result.detail ?? "登录失败", undefined, result.retryAfter);
    }
    privateHeaders(reply);
    reply.header("Set-Cookie", result.cookie!);
    return reply.code(200).send({ name: result.name });
  }));

  app.post(`${PREFIX}/auth/logout`, wrap(async (req, reply) => {
    const principal = await guard(req, reply, true);
    if (!principal) return;
    const result = await logout(req.headers.cookie, clientIp(req));
    privateHeaders(reply);
    reply.header("Set-Cookie", result.cookie);
    return reply.send({ ok: true });
  }));

  app.get(`${PREFIX}/auth/session`, wrap(async (req, reply) => {
    const principal = await guard(req, reply);
    if (!principal) return;
    return sendJson(reply, 200, { name: principal.name });
  }));

  // ----- admin accounts -----

  app.get(`${PREFIX}/admins`, wrap(async (req, reply) => {
    const principal = await guard(req, reply);
    if (!principal) return;
    return sendJson(reply, 200, { current: principal.name, admins: await listAdmins() });
  }));

  app.post(`${PREFIX}/admins`, wrap(async (req, reply) => {
    const principal = await guard(req, reply, true);
    if (!principal) return;
    const body = AdminCreateBody.parse(req.body ?? {});
    const result = await createAdmin(body, principal.actor);
    if (!result.ok) return sendProblem(reply, result.status, result.status === 409 ? "conflict" : "invalid_request", result.detail);
    return sendJson(reply, 201, { admin: result.value });
  }));

  app.post(`${PREFIX}/admins/:username/password`, wrap(async (req, reply) => {
    const principal = await guard(req, reply, true);
    if (!principal) return;
    const { username } = req.params as { username: string };
    const body = AdminPasswordBody.parse(req.body ?? {});
    const result = await changeAdminPassword({ username, password: body.password }, principal.actor, clientIp(req));
    if (!result.ok) return sendProblem(reply, result.status, result.status === 404 ? "not_found" : "invalid_request", result.detail);
    if (result.value.cookie) reply.header("Set-Cookie", result.value.cookie);
    return sendJson(reply, 200, { ok: true, username: result.value.username });
  }));

  // ----- sources -----

  app.get(`${PREFIX}/sources/meta`, wrap(async (req, reply) => {
    const principal = await guard(req, reply);
    if (!principal) return;
    const baseKinds = ["rss", "web_list", "json_list", "x_search", "mp_account", "external"];
    const extraKinds = serverModules().flatMap((m) => Object.keys(m.sourceKinds ?? {}));
    const kinds = [...new Set([...baseKinds, ...extraKinds])];
    return sendJson(reply, 200, {
      kinds: kinds.map((kind) => ({ value: kind, configKeys: supportedConfigKeys(kind) })),
      replaceableKinds: [...REPLACEABLE_SOURCE_KINDS],
      tiers: ["T1", "T1_5", "T2", "EXCLUDE_MP"],
      modes: [
        { value: "editorial", label: "编辑精选" },
        { value: "hot_signal", label: "热度信号" },
        { value: "isolated", label: "独立展示" },
      ],
      selectionClasses: Object.entries(SELECTION.classes).map(([key, value]) => ({ key, label: value.label, threshold: value.threshold })),
      uses: Object.entries(useLabels()).map(([key, label]) => ({ key, label })),
      defaults: adminSourceDefaults(),
    });
  }));

  app.get(`${PREFIX}/sources`, wrap(async (req, reply) => {
    const principal = await guard(req, reply);
    if (!principal) return;
    const q = req.query as Record<string, unknown>;
    const enabled = queryString(q.enabled);
    const pageRaw = Number(queryString(q.page) ?? "1");
    const result = await listSources({
      q: queryString(q.q),
      kind: queryString(q.kind, 40),
      health: queryString(q.health, 40),
      enabled: enabled === "true" || enabled === "false" ? enabled : undefined,
      mode: queryString(q.mode, 40),
      use: queryString(q.use, 80),
      page: Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1,
    });
    return sendJson(reply, 200, result);
  }));

  app.post(`${PREFIX}/sources/preview`, wrap(async (req, reply) => {
    const principal = await guard(req, reply, true);
    if (!principal) return;
    const body = PreviewBody.parse(req.body ?? {});
    if (!["rss", "web_list", "json_list", "x_search"].includes(body.kind)) {
      return sendProblem(reply, 400, "preview_unavailable", "该类型信源不支持预览抓取");
    }
    const preview = await previewSource({ id: body.id?.trim() || "preview", kind: body.kind as SourceRow["kind"], config: body.config });
    return sendJson(reply, 200, preview);
  }));

  app.post(`${PREFIX}/sources`, wrap(async (req, reply) => {
    const principal = await guard(req, reply, true);
    if (!principal) return;
    const result = await createSource(req.body, principal.actor);
    if (!result.created) {
      return sendProblem(reply, 409, "duplicate_source", `采集地址已被信源「${result.duplicate.name}」（${result.duplicate.id}）使用`, { duplicate: result.duplicate });
    }
    return sendJson(reply, 201, { source: { ...result.source, config: maskConfigSecrets(result.source.config) } });
  }));

  app.get(`${PREFIX}/sources/:id`, wrap(async (req, reply) => {
    const principal = await guard(req, reply);
    if (!principal) return;
    const { id } = req.params as { id: string };
    const detail = await sourceDetail(id);
    if (!detail) return sendProblem(reply, 404, "not_found", "找不到这个信源");
    return sendJson(reply, 200, maskDetail(detail));
  }));

  app.patch(`${PREFIX}/sources/:id`, wrap(async (req, reply) => {
    const principal = await guard(req, reply, true);
    if (!principal) return;
    const { id } = req.params as { id: string };
    const body = PatchBody.parse(req.body ?? {});
    const patch = body.patch && typeof body.patch === "object" && !Array.isArray(body.patch)
      ? { ...(body.patch as Record<string, unknown>) }
      : body.patch;
    if (patch && typeof patch === "object" && !Array.isArray(patch)) {
      const record = patch as Record<string, unknown>;
      if (record.config && typeof record.config === "object" && !Array.isArray(record.config)) {
        const [existing] = await sql<{ config: Record<string, unknown> }[]>`SELECT config FROM sources WHERE id = ${id}`;
        if (!existing) return sendProblem(reply, 404, "not_found", "找不到这个信源");
        record.config = restoreMaskedSecrets(record.config, existing.config);
      }
    }
    const updated = await updateSource(id, { patch, version: body.version, reason: body.reason }, principal.actor);
    if (!updated) return sendProblem(reply, 404, "not_found", "找不到这个信源");
    return sendJson(reply, 200, { source: { ...updated, config: maskConfigSecrets(updated.config) } });
  }));

  app.post(`${PREFIX}/sources/:id/preview`, wrap(async (req, reply) => {
    const principal = await guard(req, reply, true);
    if (!principal) return;
    const { id } = req.params as { id: string };
    const preview = await previewStoredSource(id);
    if (!preview) return sendProblem(reply, 404, "not_found", "找不到这个信源");
    return sendJson(reply, 200, preview);
  }));

  app.post(`${PREFIX}/sources/:id/fetch`, wrap(async (req, reply) => {
    const principal = await guard(req, reply, true);
    if (!principal) return;
    const { id } = req.params as { id: string };
    const result = await fetchNow(id, principal.actor);
    if (!result) return sendProblem(reply, 404, "not_found", "找不到这个信源");
    let note: string;
    if (result.jobId === null) {
      const [row] = await sql<{ kind: string }[]>`SELECT kind FROM sources WHERE id = ${id}`;
      note = row?.kind === "mp_account" ? "微信公众号信源没有手动抓取能力，会按正常调度抓取" : "已执行";
    } else {
      note = "任务已排队，稍后可在抓取记录里查看结果";
    }
    return sendJson(reply, 200, { ...result, note });
  }));

  // ----- runtime env configuration -----

  app.get(`${PREFIX}/settings/env`, wrap(async (req, reply) => {
    const principal = await guard(req, reply);
    if (!principal) return;
    return sendJson(reply, 200, await envViewModel());
  }));

  app.get(`${PREFIX}/settings/env/history`, wrap(async (req, reply) => {
    const principal = await guard(req, reply);
    if (!principal) return;
    const limitRaw = Number(queryString((req.query as Record<string, unknown>).limit) ?? "50");
    const limit = Number.isInteger(limitRaw) ? Math.min(Math.max(limitRaw, 1), 100) : 50;
    return sendJson(reply, 200, { rows: await envHistory(limit) });
  }));

  app.put(`${PREFIX}/settings/env`, wrap(async (req, reply) => {
    const principal = await guard(req, reply, true);
    if (!principal) return;
    const body = EnvPutBody.parse(req.body ?? {});
    return sendJson(reply, 200, await saveEnv(body, principal.actor));
  }));

  app.post(`${PREFIX}/settings/env/rollback`, wrap(async (req, reply) => {
    const principal = await guard(req, reply, true);
    if (!principal) return;
    const body = EnvRollbackBody.parse(req.body ?? {});
    return sendJson(reply, 200, await rollbackEnv(body, principal.actor));
  }));
}
