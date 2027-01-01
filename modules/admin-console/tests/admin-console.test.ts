// Admin console module: sign-in, session lifecycle and throttling, write-request origin/header checks,
// runtime/restart env saving (whitelist, validation, encryption, masking, conflicts, rollback, file
// write failures), and the source endpoints reusing admin/sources.ts with masked secrets.
import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { PRESETS } from "@aihot/site/models";
import { hashAdminPassword } from "@aihot/backend/admin/auth";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { runtimeEnv, runtimeBool, resetRuntimeConfigState } from "@aihot/backend/runtime-config";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { envHistory, envViewModel, reloadRuntimeConfig, rollbackEnv, saveEnv, startRuntimeConfig } from "@aihot/backend/runtime-config-store";
import { registerAdminConsole } from "../backend/http.ts";
import { adminSession } from "../backend/auth.ts";

const T = `admin-console-${randomUUID()}`;
const ADMIN_USER = `owner-${T}`;
const ADMIN_PASSWORD = "correct-horse-battery-staple";
const ADMIN_HASH = hashAdminPassword(ADMIN_PASSWORD);
process.env.ADMIN_USERNAME = ADMIN_USER;
process.env.ADMIN_PASSWORD_HASH = ADMIN_HASH;
process.env.ADMIN_CONFIG_SECRET = "0123456789abcdef";
process.env.FEISHU_CONTENT_PUSH_ENABLED = "false";
process.env.COLLECT_ENABLED = "true";
process.env.MODEL_CALLS_ENABLED = "true";

const createdSources: string[] = [];
const originalCredentialsDir = process.env.AIHOT_CREDENTIALS_DIR;

after(async () => {
  for (const id of createdSources) await sql`DELETE FROM sources WHERE id = ${id}`;
  await sql`DELETE FROM admin_console_admins`;
  await sql`DELETE FROM admin_console_logins`;
  await sql`DELETE FROM admin_console_login_failures`;
  await sql`DELETE FROM admin_console_runtime_config`;
  await sql`DELETE FROM admin_console_env_history`;
  await sql`DELETE FROM admin_console_processes`;
  resetRuntimeConfigState();
  if (originalCredentialsDir === undefined) delete process.env.AIHOT_CREDENTIALS_DIR; else process.env.AIHOT_CREDENTIALS_DIR = originalCredentialsDir;
  process.env.ADMIN_CONFIG_SECRET = "0123456789abcdef";
  await stopBoss();
  await closeDb();
});

type RouteHandler = (req: unknown, reply: unknown) => unknown;
const routes = new Map<string, RouteHandler>();
const fakeApp = {
  get: (p: string, h: RouteHandler) => routes.set(`GET ${p}`, h),
  post: (p: string, h: RouteHandler) => routes.set(`POST ${p}`, h),
  put: (p: string, h: RouteHandler) => routes.set(`PUT ${p}`, h),
  patch: (p: string, h: RouteHandler) => routes.set(`PATCH ${p}`, h),
  delete: (p: string, h: RouteHandler) => routes.set(`DELETE ${p}`, h),
} as unknown as FastifyInstance;
registerAdminConsole(fakeApp);

function matchRoute(method: string, pathname: string): { handler: RouteHandler; params: Record<string, string> } | null {
  const parts = pathname.split("/");
  for (const [key, handler] of routes) {
    const [m, pattern] = key.split(" ");
    if (m !== method) continue;
    const pat = pattern!.split("/");
    if (pat.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < pat.length; i++) {
      if (pat[i]!.startsWith(":")) params[pat[i]!.slice(1)] = decodeURIComponent(parts[i]!);
      else if (pat[i] !== parts[i]) { ok = false; break; }
    }
    if (ok) return { handler, params };
  }
  return null;
}

interface FakeResponse { status: number; headers: Record<string, string>; body: string }

async function request(
  method: string,
  pathWithQuery: string,
  opts: { body?: unknown; cookie?: string; headers?: Record<string, string>; ip?: string } = {},
): Promise<FakeResponse> {
  const [pathname, queryString] = pathWithQuery.split("?");
  const matched = matchRoute(method, pathname!);
  assert.ok(matched, `no route for ${method} ${pathWithQuery}`);
  const res: FakeResponse = { status: 200, headers: {}, body: "" };
  interface Reply { header(n: string, v: string): Reply; code(n: number): Reply; type(t: string): Reply; send(p: unknown): Reply }
  const reply: Reply = {
    header(name, value) { res.headers[name.toLowerCase()] = value; return reply; },
    code(status) { res.status = status; return reply; },
    type(value) { res.headers["content-type"] = value; return reply; },
    send(payload) { res.body = typeof payload === "string" ? payload : JSON.stringify(payload); return reply; },
  };
  const req = {
    headers: {
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...(opts.headers ? Object.fromEntries(Object.entries(opts.headers).map(([k, v]) => [k.toLowerCase(), v])) : {}),
    },
    body: opts.body,
    params: matched.params,
    query: Object.fromEntries(new URLSearchParams(queryString ?? "")),
    ip: opts.ip ?? "127.0.0.1",
  };
  await matched.handler(req, reply);
  return res;
}

function json(res: FakeResponse): Record<string, unknown> {
  return JSON.parse(res.body) as Record<string, unknown>;
}

const writeHeaders = { "x-admin-request": "admin-console", origin: config.siteUrl };

async function sessionCookie(): Promise<string> {
  await sql`DELETE FROM admin_console_login_failures`;
  const res = await request("POST", "/api/modules/admin-console/auth/login", {
    body: { username: ADMIN_USER, password: ADMIN_PASSWORD },
    headers: writeHeaders,
    ip: "198.51.100.20",
  });
  assert.equal(res.status, 200, res.body);
  return res.headers["set-cookie"]!.split(";")[0]!;
}

async function resetEnvState(): Promise<number> {
  await sql`DELETE FROM admin_console_runtime_config`;
  await sql`DELETE FROM admin_console_env_history`;
  await sql`DELETE FROM admin_console_processes`;
  resetRuntimeConfigState();
  process.env.ADMIN_CONFIG_SECRET = "0123456789abcdef";
  await reloadRuntimeConfig();
  return (await envViewModel()).version;
}

test("the initial admin is imported from env once, and an empty table without credentials refuses login", async () => {
  await sql`DELETE FROM admin_console_admins`;
  await sql`DELETE FROM admin_console_login_failures`;
  const saved = { username: process.env.ADMIN_USERNAME, hash: process.env.ADMIN_PASSWORD_HASH };
  try {
    delete process.env.ADMIN_USERNAME;
    delete process.env.ADMIN_PASSWORD_HASH;
    const missing = await request("POST", "/api/modules/admin-console/auth/login", {
      body: { username: "admin", password: "whatever-password" },
      headers: writeHeaders,
      ip: "203.0.113.20",
    });
    assert.equal(missing.status, 503);
    assert.match(String(json(missing).detail), /管理员账号/);
    const none = await sql`SELECT 1 FROM admin_console_admins`;
    assert.equal(none.length, 0);
  } finally {
    process.env.ADMIN_USERNAME = saved.username;
    process.env.ADMIN_PASSWORD_HASH = saved.hash;
  }
  const ok = await request("POST", "/api/modules/admin-console/auth/login", {
    body: { username: ADMIN_USER, password: ADMIN_PASSWORD },
    headers: writeHeaders,
    ip: "203.0.113.21",
  });
  assert.equal(ok.status, 200, ok.body);
  const rows = await sql<{ created_by: string; password_hash: string }[]>`
    SELECT created_by, password_hash FROM admin_console_admins WHERE username = ${ADMIN_USER}`;
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.created_by, "env");
  assert.equal(rows[0]?.password_hash, ADMIN_HASH);
});

test("login throttles repeated failures, issues an HttpOnly session, and logout ends it", async () => {
  await sql`DELETE FROM admin_console_admins`;
  await sql`DELETE FROM admin_console_logins`;
  await sql`DELETE FROM admin_console_login_failures`;
  for (let i = 0; i < 5; i++) {
    const res = await request("POST", "/api/modules/admin-console/auth/login", {
      body: { username: ADMIN_USER, password: "wrong-password" },
      headers: writeHeaders,
      ip: "203.0.113.10",
    });
    assert.equal(res.status, 401);
    assert.equal(json(res).detail, "账号或密码错误");
  }
  const limited = await request("POST", "/api/modules/admin-console/auth/login", {
    body: { username: ADMIN_USER, password: ADMIN_PASSWORD },
    headers: writeHeaders,
    ip: "203.0.113.10",
  });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers["retry-after"], "900");

  const ok = await request("POST", "/api/modules/admin-console/auth/login", {
    body: { username: ADMIN_USER, password: ADMIN_PASSWORD },
    headers: writeHeaders,
    ip: "203.0.113.11",
  });
  assert.equal(ok.status, 200);
  const setCookie = ok.headers["set-cookie"]!;
  assert.match(setCookie, /^admin_console_session=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Lax/);
  const cookie = setCookie.split(";")[0]!;

  const session = await request("GET", "/api/modules/admin-console/auth/session", { cookie });
  assert.equal(session.status, 200);
  assert.deepEqual(json(session), { name: ADMIN_USER });
  assert.equal(session.headers["cache-control"], "private, no-store");
  assert.equal(session.headers["x-robots-tag"], "noindex, nofollow");

  const out = await request("POST", "/api/modules/admin-console/auth/logout", { cookie, headers: writeHeaders, ip: "203.0.113.11" });
  assert.equal(out.status, 200);
  assert.match(out.headers["set-cookie"]!, /Max-Age=0/);
  const stale = await request("GET", "/api/modules/admin-console/auth/session", { cookie });
  assert.equal(stale.status, 401);

  const audits = await sql<{ action: string }[]>`SELECT action FROM audit_log WHERE subject = 'admin:auth' AND action LIKE 'auth.%'`;
  const actions = new Set(audits.map((row) => row.action));
  assert.ok(actions.has("auth.login_failed"));
  assert.ok(actions.has("auth.login"));
  assert.ok(actions.has("auth.logout"));
  const failures = await sql`SELECT 1 FROM admin_console_login_failures WHERE username = ${ADMIN_USER}`;
  assert.ok(failures.length >= 5);
});

test("a session stored under an older credential is rejected and removed", async () => {
  await sql`DELETE FROM admin_console_logins`;
  const token = `stale-token-${T}`;
  const hash = (await import("node:crypto")).createHash("sha256").update(token).digest("hex");
  await sql`
    INSERT INTO admin_console_logins (token_hash, username, credential_stamp, idle_expires_at, expires_at)
    VALUES (${hash}, ${ADMIN_USER}, 'old-stamp', now() + interval '1 hour', now() + interval '1 hour')`;
  const principal = await adminSession(`admin_console_session=${encodeURIComponent(token)}`);
  assert.equal(principal, null);
  const rows = await sql`SELECT 1 FROM admin_console_logins WHERE token_hash = ${hash}`;
  assert.equal(rows.length, 0);
});

test("admin accounts are stored hashed, created in the console with audit, and password changes end old sessions", async () => {
  const owner = await sessionCookie();
  const list = await request("GET", "/api/modules/admin-console/admins", { cookie: owner });
  assert.equal(list.status, 200, list.body);
  const listed = json(list) as { current: string; admins: Array<{ username: string; createdBy: string; createdAt: string; updatedAt: string }> };
  assert.equal(listed.current, ADMIN_USER);
  const ownerRow = listed.admins.find((admin) => admin.username === ADMIN_USER);
  assert.equal(ownerRow?.createdBy, "env");
  assert.equal(list.body.includes("password_hash"), false);
  assert.equal(list.body.includes(ADMIN_HASH), false);

  const second = `second-${randomUUID().slice(0, 8)}`;
  const secondPassword = "second-password-123";
  const created = await request("POST", "/api/modules/admin-console/admins", {
    cookie: owner,
    headers: writeHeaders,
    body: { username: second, password: secondPassword },
  });
  assert.equal(created.status, 201, created.body);
  assert.equal(created.body.includes(secondPassword), false);
  assert.equal(created.body.includes("password_hash"), false);
  const createdAdmin = (json(created) as { admin: { username: string; createdBy: string; createdAt: string } }).admin;
  assert.equal(createdAdmin.username, second);
  assert.equal(createdAdmin.createdBy, `admin:${ADMIN_USER}`);
  assert.ok(!Number.isNaN(Date.parse(createdAdmin.createdAt)));
  const [stored] = await sql<{ password_hash: string; created_by: string }[]>`
    SELECT password_hash, created_by FROM admin_console_admins WHERE username = ${second}`;
  assert.equal(stored?.created_by, `admin:${ADMIN_USER}`);
  assert.notEqual(stored?.password_hash, secondPassword);
  assert.match(stored?.password_hash ?? "", /^scrypt\$/);
  const createAudits = await sql<{ action: string; subject: string; after: unknown }[]>`
    SELECT action, subject, after FROM audit_log WHERE subject = ${`admin:${second}`} AND action = 'admin.create'`;
  assert.ok(createAudits.length >= 1);
  assert.equal(JSON.stringify(createAudits).includes(secondPassword), false);
  assert.equal(JSON.stringify(createAudits).includes(stored?.password_hash ?? ""), false);

  const duplicate = await request("POST", "/api/modules/admin-console/admins", {
    cookie: owner,
    headers: writeHeaders,
    body: { username: second, password: "another-password" },
  });
  assert.equal(duplicate.status, 409);
  assert.match(String(json(duplicate).detail), /已存在/);
  const invalidName = await request("POST", "/api/modules/admin-console/admins", {
    cookie: owner,
    headers: writeHeaders,
    body: { username: "a!", password: "12345678" },
  });
  assert.equal(invalidName.status, 400);
  const shortPassword = await request("POST", "/api/modules/admin-console/admins", {
    cookie: owner,
    headers: writeHeaders,
    body: { username: `short-${randomUUID().slice(0, 8)}`, password: "short" },
  });
  assert.equal(shortPassword.status, 400);
  const missingHeader = await request("POST", "/api/modules/admin-console/admins", {
    cookie: owner,
    body: { username: `csrf-${randomUUID().slice(0, 8)}`, password: "password-123" },
    headers: { origin: config.siteUrl },
  });
  assert.equal(missingHeader.status, 403);

  await sql`DELETE FROM admin_console_login_failures`;
  const secondLogin = await request("POST", "/api/modules/admin-console/auth/login", {
    body: { username: second, password: secondPassword },
    headers: writeHeaders,
    ip: "198.51.100.30",
  });
  assert.equal(secondLogin.status, 200, secondLogin.body);
  const secondCookie = secondLogin.headers["set-cookie"]!.split(";")[0]!;

  const changed = await request("POST", `/api/modules/admin-console/admins/${second}/password`, {
    cookie: owner,
    headers: writeHeaders,
    body: { password: "second-password-456" },
  });
  assert.equal(changed.status, 200, changed.body);
  assert.equal(changed.headers["set-cookie"], undefined);
  const staleSecond = await request("GET", "/api/modules/admin-console/auth/session", { cookie: secondCookie });
  assert.equal(staleSecond.status, 401);
  const oldSecondLogin = await request("POST", "/api/modules/admin-console/auth/login", {
    body: { username: second, password: secondPassword },
    headers: writeHeaders,
    ip: "198.51.100.31",
  });
  assert.equal(oldSecondLogin.status, 401);
  const freshSecondLogin = await request("POST", "/api/modules/admin-console/auth/login", {
    body: { username: second, password: "second-password-456" },
    headers: writeHeaders,
    ip: "198.51.100.32",
  });
  assert.equal(freshSecondLogin.status, 200, freshSecondLogin.body);
  const freshSecondCookie = freshSecondLogin.headers["set-cookie"]!.split(";")[0]!;

  const selfChange = await request("POST", `/api/modules/admin-console/admins/${second}/password`, {
    cookie: freshSecondCookie,
    headers: writeHeaders,
    body: { password: "second-password-789" },
  });
  assert.equal(selfChange.status, 200, selfChange.body);
  assert.match(selfChange.headers["set-cookie"] ?? "", /^admin_console_session=/);
  const newestSecondCookie = selfChange.headers["set-cookie"]!.split(";")[0]!;
  const oldSecondSession = await request("GET", "/api/modules/admin-console/auth/session", { cookie: freshSecondCookie });
  assert.equal(oldSecondSession.status, 401);
  const newestSecondSession = await request("GET", "/api/modules/admin-console/auth/session", { cookie: newestSecondCookie });
  assert.equal(newestSecondSession.status, 200);
  const ownerStill = await request("GET", "/api/modules/admin-console/auth/session", { cookie: owner });
  assert.equal(ownerStill.status, 200);

  const unknown = await request("POST", "/api/modules/admin-console/admins/missing-account/password", {
    cookie: owner,
    headers: writeHeaders,
    body: { password: "password-123" },
  });
  assert.equal(unknown.status, 404);

  const passwordAudits = await sql<{ action: string; subject: string; before: unknown; after: unknown }[]>`
    SELECT action, subject, before, after FROM audit_log WHERE action = 'admin.password_change'`;
  assert.ok(passwordAudits.some((entry) => entry.subject === `admin:${second}`));
  assert.equal(JSON.stringify(passwordAudits).includes("second-password-456"), false);
  assert.equal(JSON.stringify(passwordAudits).includes("second-password-789"), false);
  const [finalRow] = await sql<{ password_hash: string }[]>`SELECT password_hash FROM admin_console_admins WHERE username = ${second}`;
  assert.match(finalRow?.password_hash ?? "", /^scrypt\$/);
  assert.notEqual(finalRow?.password_hash, stored?.password_hash);
});

test("writes require the custom header and same-origin Origin/Referer; reads require a session", async () => {
  const cookie = await sessionCookie();
  const noSession = await request("GET", "/api/modules/admin-console/sources");
  assert.equal(noSession.status, 401);

  const missingHeader = await request("PATCH", "/api/modules/admin-console/sources/none", {
    cookie,
    body: { patch: { enabled: false }, version: "2026-01-01T00:00:00.000Z" },
    headers: { origin: config.siteUrl },
  });
  assert.equal(missingHeader.status, 403);
  assert.equal(json(missingHeader).code, "forbidden");

  const badOrigin = await request("PATCH", "/api/modules/admin-console/sources/none", {
    cookie,
    body: { patch: { enabled: false }, version: "2026-01-01T00:00:00.000Z" },
    headers: { "x-admin-request": "admin-console", origin: "https://evil.example" },
  });
  assert.equal(badOrigin.status, 403);

  const allowed = await request("PATCH", "/api/modules/admin-console/sources/none", {
    cookie,
    body: { patch: { enabled: false }, version: "2026-01-01T00:00:00.000Z" },
    headers: writeHeaders,
  });
  assert.equal(allowed.status, 404);
});

test("env saving rejects non-whitelisted keys, invalid values and dependency gaps, but closing a valve is never blocked", async () => {
  const version = await resetEnvState();
  await assert.rejects(saveEnv({ version, changes: { DATABASE_URL: { value: "postgres://x" } } }, "admin:test"), /不允许在后台修改 DATABASE_URL/);
  await assert.rejects(saveEnv({ version, changes: { NOT_A_KEY: { value: "x" } } }, "admin:test"), /不在可编辑清单/);
  await assert.rejects(saveEnv({ version, changes: { LLM_JSON_MODE: { value: "yes" } } }, "admin:test"), /只接受 true 或 false/);
  await assert.rejects(saveEnv({ version, changes: { INDEXNOW_KEY: { value: "abc" } } }, "admin:test"), /32 位/);

  const preset = Object.entries(PRESETS).find(([, value]) => !process.env[value.apiKeyEnv]);
  assert.ok(preset, "a model preset with an unconfigured provider key is needed for this test");
  const [presetName, presetDef] = preset!;
  await assert.rejects(
    saveEnv({ version, changes: { PREFILTER_MODEL: { value: presetName } } }, "admin:test"),
    new RegExp(`需要同时配置 ${presetDef.apiKeyEnv}`),
  );

  const closed = await saveEnv({
    version,
    changes: { MODEL_CALLS_ENABLED: { value: "false" }, PREFILTER_MODEL: { value: presetName } },
  }, "admin:test");
  assert.equal(closed.snapshotApplied, true);
  assert.equal(runtimeBool("MODEL_CALLS_ENABLED"), false);
  assert.equal(runtimeEnv("PREFILTER_MODEL"), presetName);

  delete process.env.ADMIN_CONFIG_SECRET;
  await assert.rejects(
    saveEnv({ version: closed.version, changes: { LLM_API_KEY: { value: "sk-secret-value" } } }, "admin:test"),
    /ADMIN_CONFIG_SECRET/,
  );
  process.env.ADMIN_CONFIG_SECRET = "0123456789abcdef";
  await resetEnvState();
});

test("runtime saves apply immediately, audit without secrets, and secret values stay encrypted and hidden", async () => {
  const version = await resetEnvState();
  const cookie = await sessionCookie();
  const res = await request("PUT", "/api/modules/admin-console/settings/env", {
    cookie,
    headers: writeHeaders,
    body: { version, reason: "test model switch", changes: { LLM_MODEL: { value: "admin-test-model" } } },
  });
  assert.equal(res.status, 200, res.body);
  const flags = json(res);
  assert.equal(flags.runtimeChanged, 1);
  assert.equal(flags.restartChanged, 0);
  assert.equal(flags.needsRestart, false);
  assert.equal(runtimeEnv("LLM_MODEL"), "admin-test-model");

  const view = await envViewModel();
  const model = view.groups.flatMap((group) => group.items).find((item) => item.key === "LLM_MODEL");
  assert.equal(model?.value, "admin-test-model");
  assert.equal(model?.source, "database");
  assert.equal(model?.configured, true);

  const secretText = `sk-live-${T}-secret`;
  const secret = await saveEnv({
    version: Number(flags.version),
    changes: { LLM_API_KEY: { value: secretText } },
  }, "admin:test");
  assert.equal(secret.restartChanged, 0);
  assert.equal(secret.snapshotApplied, true);
  const [row] = await sql<{ value: string; is_secret: boolean }[]>`SELECT value, is_secret FROM admin_console_runtime_config WHERE key = 'LLM_API_KEY'`;
  assert.equal(row?.is_secret, true);
  assert.notEqual(row?.value, secretText);
  assert.match(row?.value ?? "", /^v1\./);
  assert.equal(runtimeEnv("LLM_API_KEY"), secretText);

  const afterSave = await envViewModel();
  const keyItem = afterSave.groups.flatMap((group) => group.items).find((item) => item.key === "LLM_API_KEY");
  assert.equal(keyItem?.value, null);
  assert.equal(keyItem?.configured, true);
  assert.equal(keyItem?.source, "database");

  const history = await envHistory(10);
  const secretChange = history.flatMap((entry) => entry.changes).find((change) => change.key === "LLM_API_KEY");
  assert.equal(secretChange?.secret, true);
  assert.equal("before" in (secretChange ?? {}), false);
  assert.equal("after" in (secretChange ?? {}), false);
  assert.equal(JSON.stringify(history).includes(secretText), false);

  const [auditRow] = await sql<{ before: unknown; after: unknown; action: string }[]>`
    SELECT before, after, action FROM audit_log WHERE action = 'env.update' ORDER BY id DESC LIMIT 1`;
  assert.equal(auditRow?.action, "env.update");
  assert.equal(JSON.stringify(auditRow).includes(secretText), false);

  const cleared = await saveEnv({ version: secret.version, changes: { LLM_API_KEY: { clear: true } } }, "admin:test");
  assert.equal(cleared.runtimeChanged, 1);
  const afterClear = await envViewModel();
  const clearedItem = afterClear.groups.flatMap((group) => group.items).find((item) => item.key === "LLM_API_KEY");
  assert.equal(clearedItem?.configured, false);
  assert.equal(clearedItem?.source, "unset");

  const allRows = await sql`SELECT key, value FROM admin_console_runtime_config`;
  assert.equal(JSON.stringify(allRows).includes(secretText), false);
  const histories = await envHistory(20);
  const clearChange = histories[0]?.changes.find((change) => change.key === "LLM_API_KEY");
  assert.equal(clearChange?.change, "clear");
  assert.equal(JSON.stringify(histories).includes(secretText), false);

  const audited = await sql`SELECT before, after FROM audit_log`;
  assert.equal(JSON.stringify(audited).includes(secretText), false);
});

test("stale versions conflict, and rollback restores the earlier value as a new history version", async () => {
  const v0 = await resetEnvState();
  const first = await saveEnv({ version: v0, changes: { LLM_MODEL: { value: "value-a" } } }, "admin:test");
  const second = await saveEnv({ version: first.version, changes: { LLM_MODEL: { value: "value-b" } } }, "admin:test");
  assert.equal(runtimeEnv("LLM_MODEL"), "value-b");

  await assert.rejects(saveEnv({ version: first.version, changes: { LLM_MODEL: { value: "value-c" } } }, "admin:test"), /刷新/);

  const history = await envHistory(10);
  const secondEntry = history.find((entry) => entry.id === second.version);
  assert.ok(secondEntry);
  const rolled = await rollbackEnv({ version: second.version, historyId: secondEntry!.id, reason: "revert" }, "admin:test");
  assert.equal(rolled.runtimeChanged, 1);
  assert.equal(runtimeEnv("LLM_MODEL"), "value-a");
  assert.equal(rolled.version > second.version, true);
  const latest = (await envHistory(1))[0];
  assert.equal(latest?.action, "rollback");
  assert.equal(latest?.targetId, secondEntry!.id);
  const audits = await sql`SELECT 1 FROM audit_log WHERE action = 'env.rollback'`;
  assert.ok(audits.length >= 1);
});

test("restart-class keys write the mounted credential file atomically with a backup and report needing a restart", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "admin-console-creds-"));
  const file = path.join(dir, "auth.env");
  writeFileSync(file, "# keep this comment\nSESSION_SECRET=old-secret-value\nOTHER=keep\n", { mode: 0o600 });
  process.env.AIHOT_CREDENTIALS_DIR = dir;
  try {
    const version = await resetEnvState();
    const result = await saveEnv({ version, changes: { SESSION_SECRET: { value: "new-secret-value" } } }, "admin:test");
    assert.equal(result.runtimeChanged, 0);
    assert.equal(result.restartChanged, 1);
    assert.equal(result.needsRestart, true);
    const text = readFileSync(file, "utf8");
    assert.ok(text.includes("# keep this comment"));
    assert.ok(text.includes("OTHER=keep"));
    assert.ok(text.includes("SESSION_SECRET=new-secret-value"));
    assert.ok(readFileSync(`${file}.bak`, "utf8").includes("SESSION_SECRET=old-secret-value"));
    assert.equal(runtimeEnv("SESSION_SECRET") === "new-secret-value", false);

    const view = await envViewModel();
    const item = view.groups.flatMap((group) => group.items).find((entry) => entry.key === "SESSION_SECRET");
    assert.equal(item?.source, "file");
    assert.equal(item?.value, null);
    assert.equal(item?.configured, true);
    const history = await envHistory(5);
    assert.equal(JSON.stringify(history).includes("new-secret-value"), false);
    assert.equal(JSON.stringify(history).includes("old-secret-value"), false);

    await assert.rejects(saveEnv({ version, changes: { SESSION_SECRET: { value: "another" } } }, "admin:test"), /刷新/);
  } finally {
    if (originalCredentialsDir === undefined) delete process.env.AIHOT_CREDENTIALS_DIR;
    else process.env.AIHOT_CREDENTIALS_DIR = originalCredentialsDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed config file write rolls the database change back and reports the reason", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "admin-console-fail-"));
  const blocker = path.join(dir, "not-a-directory");
  writeFileSync(blocker, "x");
  process.env.AIHOT_CREDENTIALS_DIR = blocker;
  try {
    const version = await resetEnvState();
    await assert.rejects(
      saveEnv({
        version,
        changes: { LLM_MODEL: { value: "must-roll-back" }, SESSION_SECRET: { value: "will-fail" } },
      }, "admin:test"),
      (error: unknown) => {
        const coded = error as { statusCode?: number; message?: string };
        assert.equal(coded.statusCode, 503);
        assert.match(coded.message ?? "", /无法写入配置文件/);
        return true;
      },
    );
    const rows = await sql`SELECT 1 FROM admin_console_runtime_config WHERE key = 'LLM_MODEL'`;
    assert.equal(rows.length, 0);
    const history = await envHistory(10);
    assert.equal(history.length, 0);
    assert.equal(runtimeEnv("LLM_MODEL") === "must-roll-back", false);
  } finally {
    if (originalCredentialsDir === undefined) delete process.env.AIHOT_CREDENTIALS_DIR;
    else process.env.AIHOT_CREDENTIALS_DIR = originalCredentialsDir;
    rmSync(dir, { recursive: true, force: true });
    await resetEnvState();
  }
});

test("source endpoints mask secrets in responses and audit, restore untouched placeholders on save, and reject duplicate addresses", async () => {
  const cookie = await sessionCookie();
  const id = `test-src-${T}`;
  const url = `https://example.com/${T}/feed.json`;
  const secretHeader = `Bearer ${T}-source-token`;
  createdSources.push(id);
  const created = await request("POST", "/api/modules/admin-console/sources", {
    cookie,
    headers: writeHeaders,
    body: {
      id,
      name: `Test Source ${T}`,
      kind: "json_list",
      config: { url, headers: { Authorization: secretHeader } },
      tier: "T2",
      participation_mode: "editorial",
    },
  });
  assert.equal(created.status, 201, created.body);
  assert.equal(created.body.includes(secretHeader), false);

  const detail = await request("GET", `/api/modules/admin-console/sources/${id}`, { cookie });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.includes(secretHeader), false);
  const body = json(detail) as { source: { config: { headers: { Authorization: string } }; updated_at: string } };
  assert.equal(body.source.config.headers.Authorization, "••••••");

  const patched = await request("PATCH", `/api/modules/admin-console/sources/${id}`, {
    cookie,
    headers: writeHeaders,
    body: {
      patch: {
        name: `Renamed Source ${T}`,
        kind: "json_list",
        config: { url, headers: { Authorization: "••••••" } },
      },
      version: body.source.updated_at,
      reason: "rename",
    },
  });
  assert.equal(patched.status, 200, patched.body);
  assert.equal(patched.body.includes(secretHeader), false);
  const [stored] = await sql<{ config: { headers: { Authorization: string } } }[]>`SELECT config FROM sources WHERE id = ${id}`;
  assert.equal(stored?.config.headers.Authorization, secretHeader);

  const duplicate = await request("POST", "/api/modules/admin-console/sources", {
    cookie,
    headers: writeHeaders,
    body: {
      id: `${id}-dup`,
      name: "Duplicate",
      kind: "json_list",
      config: { url, headers: { Authorization: "other" } },
    },
  });
  assert.equal(duplicate.status, 409);
  assert.equal(json(duplicate).code, "duplicate_source");
  assert.equal((json(duplicate).duplicate as { id: string }).id, id);

  const audits = await sql`SELECT before, after FROM audit_log WHERE subject = ${`source:${id}`}`;
  assert.ok(audits.length >= 2);
  assert.equal(JSON.stringify(audits).includes(secretHeader), false);
});

test("startRuntimeConfig registers a process heartbeat and reports it in the env view", async () => {
  const stop = await startRuntimeConfig("api");
  try {
    await envViewModel();
    const [row] = await sql<{ name: string; loaded_version: string }[]>`
      SELECT name, loaded_version FROM admin_console_processes WHERE name = 'api'`;
    assert.equal(row?.name, "api");
    assert.ok(Number(row?.loaded_version) >= 0);
  } finally {
    stop();
  }
});
