// Admin identity for the admin-console module: administrator accounts and salted scrypt password
// hashes in the module's own table (seeded once from the env credential pair when the table is
// empty), database-backed sessions, and login rate limiting. Session checks compare the account's
// current password hash so changing a password ends its earlier sessions.
import { randomBytes } from "node:crypto";
import { actorOf, cookie, devPrincipal, hashAdminPassword, parseCookies, validAdminPasswordHash, verifyAdminPassword } from "@aihot/backend/admin/auth";
import { audit } from "@aihot/backend/audit";
import { credential, isProduction } from "@aihot/backend/config";
import { sql } from "@aihot/backend/db";
import { sha256 } from "@aihot/backend/lib/ids";
import type { Previewer } from "@aihot/backend/modules";
import type { AdminAccount } from "../shared/contracts.ts";

export const SESSION_COOKIE = "admin_console_session";
const IDLE_SECONDS = 12 * 60 * 60;
const MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const PAIR_LIMIT = 5;
const IP_LIMIT = 20;
const USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,39}$/;
// A valid-format hash used only to keep an unknown username's failed login as costly as a known one.
const DUMMY_PASSWORD_HASH = `scrypt$${"0".repeat(32)}$${"0".repeat(128)}`;

interface AdminCredentialRow {
  username: string;
  password_hash: string;
}

export type AdminActionResult<T = undefined> =
  | { ok: true; value: T }
  | { ok: false; status: number; detail: string };

function credentialStamp(username: string, passwordHash: string): string {
  return sha256(`${username}\n${passwordHash}`);
}

function safeEqualText(a: string, b: string): boolean {
  return sha256(a) === sha256(b);
}

function isoTime(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function accountView(row: { username: string; created_by: string; created_at: Date | string; updated_at: Date | string }): AdminAccount {
  return { username: row.username, createdBy: row.created_by, createdAt: isoTime(row.created_at), updatedAt: isoTime(row.updated_at) };
}

export function sessionCookie(token: string): string {
  return cookie(SESSION_COOKIE, token, MAX_AGE_SECONDS, isProduction);
}

export function clearSessionCookie(): string {
  return `${cookie(SESSION_COOKIE, "", 0, isProduction)}; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

async function countAdmins(): Promise<number> {
  const [row] = await sql<{ count: number }[]>`SELECT count(*)::int AS count FROM admin_console_admins`;
  return row?.count ?? 0;
}

/** Imports the deployment's initial admin credential pair once, only while no admin exists. */
async function seedAdminFromEnv(): Promise<void> {
  const username = (credential("auth", "ADMIN_USERNAME") ?? "").trim().slice(0, 120);
  const passwordHash = credential("auth", "ADMIN_PASSWORD_HASH") ?? "";
  if (!username || !validAdminPasswordHash(passwordHash)) return;
  await sql`
    INSERT INTO admin_console_admins (username, password_hash, created_by)
    SELECT ${username}, ${passwordHash}, 'env'
    WHERE NOT EXISTS (SELECT 1 FROM admin_console_admins)
    ON CONFLICT (username) DO NOTHING`;
}

async function ensureAdminBootstrapped(): Promise<void> {
  if ((await countAdmins()) === 0) await seedAdminFromEnv();
}

async function findAdmin(username: string): Promise<AdminCredentialRow | null> {
  const [row] = await sql<AdminCredentialRow[]>`SELECT username, password_hash FROM admin_console_admins WHERE username = ${username}`;
  return row ?? null;
}

async function createSession(username: string, passwordHash: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await sql`
    INSERT INTO admin_console_logins (token_hash, username, credential_stamp, idle_expires_at, expires_at)
    VALUES (${sha256(token)}, ${username}, ${credentialStamp(username, passwordHash)}, now() + make_interval(secs => ${IDLE_SECONDS}), now() + make_interval(secs => ${MAX_AGE_SECONDS}))`;
  await sql`DELETE FROM admin_console_logins WHERE expires_at < now() OR idle_expires_at < now()`;
  return sessionCookie(token);
}

export interface LoginResult {
  ok: boolean;
  status: number;
  detail?: string;
  retryAfter?: number;
  cookie?: string;
  name?: string;
}

export async function login(input: { username: string; password: string }, ip: string): Promise<LoginResult> {
  const username = (input.username ?? "").trim().slice(0, 120);
  const password = input.password ?? "";
  if (!username || !password) return { ok: false, status: 400, detail: "请输入账号和密码" };
  await ensureAdminBootstrapped();
  await sql`DELETE FROM admin_console_login_failures WHERE id IN (SELECT id FROM admin_console_login_failures WHERE failed_at < now() - interval '1 day')`;
  const [counts] = await sql<{ pair: number; by_ip: number }[]>`
    SELECT
      count(*) FILTER (WHERE username = ${username} AND ip = ${ip})::int AS pair,
      count(*) FILTER (WHERE ip = ${ip})::int AS by_ip
    FROM admin_console_login_failures
    WHERE failed_at > now() - interval '15 minutes' AND (username = ${username} OR ip = ${ip})`;
  if ((counts?.pair ?? 0) >= PAIR_LIMIT || (counts?.by_ip ?? 0) >= IP_LIMIT) {
    await audit("anonymous", "auth.login_failed", "admin:auth", null, null, { username, ip, reason: "rate_limited" });
    return { ok: false, status: 429, detail: "登录失败次数过多，请稍后再试", retryAfter: 15 * 60 };
  }
  const row = await findAdmin(username);
  if (!row && (await countAdmins()) === 0) {
    return { ok: false, status: 503, detail: "后台尚未初始化管理员账号（首次部署需在 .env 设置 ADMIN_USERNAME / ADMIN_PASSWORD_HASH 后重启 API）" };
  }
  const userOk = row !== null && safeEqualText(username, row.username);
  const passwordOk = verifyAdminPassword(password, row?.password_hash ?? DUMMY_PASSWORD_HASH);
  if (!userOk || !passwordOk) {
    await sql`INSERT INTO admin_console_login_failures (username, ip) VALUES (${username}, ${ip})`;
    await audit("anonymous", "auth.login_failed", "admin:auth", null, null, { username, ip, reason: "invalid_credentials" });
    return { ok: false, status: 401, detail: "账号或密码错误" };
  }
  await sql`DELETE FROM admin_console_login_failures WHERE username = ${username} AND ip = ${ip}`;
  const cookieValue = await createSession(row!.username, row!.password_hash);
  await audit(`admin:${row!.username}`, "auth.login", "admin:auth", null, null, { ip });
  return { ok: true, status: 200, cookie: cookieValue, name: row!.username };
}

/** The signed-in admin for a Cookie header, or null; expired and stale-credential sessions are removed. */
export async function adminSession(cookieHeader: string | undefined): Promise<Previewer | null> {
  const token = parseCookies(cookieHeader)[SESSION_COOKIE];
  if (!token) return null;
  await ensureAdminBootstrapped();
  const tokenHash = sha256(token);
  const [row] = await sql<{ username: string; credential_stamp: string; idle_expires_at: Date; expires_at: Date }[]>`
    SELECT username, credential_stamp, idle_expires_at, expires_at FROM admin_console_logins WHERE token_hash = ${tokenHash}`;
  if (!row) return null;
  const now = Date.now();
  if (new Date(row.expires_at).getTime() <= now || new Date(row.idle_expires_at).getTime() <= now) {
    await sql`DELETE FROM admin_console_logins WHERE token_hash = ${tokenHash}`;
    return null;
  }
  const admin = await findAdmin(row.username);
  if (!admin) {
    await sql`DELETE FROM admin_console_logins WHERE token_hash = ${tokenHash}`;
    return null;
  }
  if (row.credential_stamp !== credentialStamp(admin.username, admin.password_hash)) {
    await sql`DELETE FROM admin_console_logins WHERE token_hash = ${tokenHash}`;
    await audit("system", "auth.credentials_changed", `admin:${row.username}`, null, null, { invalidated: "session" });
    return null;
  }
  await sql`UPDATE admin_console_logins SET last_seen_at = now(), idle_expires_at = now() + make_interval(secs => ${IDLE_SECONDS})
    WHERE token_hash = ${tokenHash}`;
  return { name: row.username, actor: `admin:${row.username}` };
}

/** Admin identity for module routes: the development stand-in outside production, else the session. */
export async function requireAdmin(req: { headers: Record<string, unknown> }): Promise<Previewer | null> {
  const dev = devPrincipal();
  if (dev) return { name: dev.name, actor: actorOf(dev) };
  return adminSession(req.headers.cookie as string | undefined);
}

export async function logout(cookieHeader: string | undefined, ip: string): Promise<{ actor: string | null; cookie: string }> {
  const token = parseCookies(cookieHeader)[SESSION_COOKIE];
  let actor: string | null = null;
  if (token) {
    const tokenHash = sha256(token);
    const [row] = await sql<{ username: string }[]>`DELETE FROM admin_console_logins WHERE token_hash = ${tokenHash} RETURNING username`;
    if (row) {
      actor = `admin:${row.username}`;
      await audit(actor, "auth.logout", "admin:auth", null, null, { ip });
    }
  }
  return { actor, cookie: clearSessionCookie() };
}

export async function listAdmins(): Promise<AdminAccount[]> {
  await ensureAdminBootstrapped();
  const rows = await sql<{ username: string; created_by: string; created_at: Date; updated_at: Date }[]>`
    SELECT username, created_by, created_at, updated_at FROM admin_console_admins ORDER BY created_at ASC, username ASC`;
  return rows.map(accountView);
}

export async function createAdmin(input: { username: string; password: string }, actor: string): Promise<AdminActionResult<AdminAccount>> {
  const username = (input.username ?? "").trim();
  const password = input.password ?? "";
  if (!USERNAME_PATTERN.test(username)) {
    return { ok: false, status: 400, detail: "用户名需为 3–40 位，以字母或数字开头，只能包含字母、数字、点、下划线或短横线" };
  }
  if (password.length < 8) return { ok: false, status: 400, detail: "密码至少 8 位" };
  if (password.length > 200) return { ok: false, status: 400, detail: "密码不能超过 200 位" };
  await ensureAdminBootstrapped();
  if (await findAdmin(username)) return { ok: false, status: 409, detail: `管理员账号 ${username} 已存在` };
  const passwordHash = hashAdminPassword(password);
  try {
    const [row] = await sql<{ username: string; created_by: string; created_at: Date; updated_at: Date }[]>`
      INSERT INTO admin_console_admins (username, password_hash, created_by)
      VALUES (${username}, ${passwordHash}, ${actor})
      RETURNING username, created_by, created_at, updated_at`;
    await audit(actor, "admin.create", `admin:${username}`, null, null, { username, created_by: actor });
    return { ok: true, value: accountView(row!) };
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return { ok: false, status: 409, detail: `管理员账号 ${username} 已存在` };
    throw error;
  }
}

export async function changeAdminPassword(
  input: { username: string; password: string },
  actor: string,
  ip?: string,
): Promise<AdminActionResult<{ username: string; cookie?: string }>> {
  const username = (input.username ?? "").trim().slice(0, 120);
  const password = input.password ?? "";
  if (password.length < 8) return { ok: false, status: 400, detail: "密码至少 8 位" };
  if (password.length > 200) return { ok: false, status: 400, detail: "密码不能超过 200 位" };
  await ensureAdminBootstrapped();
  const existing = await findAdmin(username);
  if (!existing) return { ok: false, status: 404, detail: "找不到这个管理员账号" };
  const passwordHash = hashAdminPassword(password);
  await sql`UPDATE admin_console_admins SET password_hash = ${passwordHash}, updated_at = now() WHERE username = ${username}`;
  await sql`DELETE FROM admin_console_logins WHERE username = ${username}`;
  const isSelf = actor === `admin:${username}`;
  const cookieValue = isSelf ? await createSession(username, passwordHash) : undefined;
  await audit(actor, "admin.password_change", `admin:${username}`, null, null, { username, ip: ip ?? null });
  return { ok: true, value: { username, ...(cookieValue ? { cookie: cookieValue } : {}) } };
}

export function sessionCookieName(): string {
  return SESSION_COOKIE;
}
