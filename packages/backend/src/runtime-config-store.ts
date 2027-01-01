// Database/file side of the runtime configuration: loads the snapshot the API and worker read,
// records each process's loaded config for the admin page, and saves / rolls back changes as an
// audited transaction. Secrets are encrypted at rest in the database and in the history.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { audit, Conflict } from "./audit.ts";
import { sql, type Db } from "./db.ts";
import { sha256 } from "./lib/ids.ts";
import { logError } from "./lib/log-error.ts";
import {
  ENV_BY_KEY, ENV_GROUPS, ENV_KEYS, ENV_ITEMS, FORBIDDEN_ENV_KEYS, VALVE_KEYS,
  applyRuntimeConfigSnapshot, decryptSecret, encryptSecret, envFileTarget, envItemDefault,
  markRuntimeConfigFailure, masterKeyStatus, parseEnvFile, presetNamed, readCredentialFile, updateEnvFileText,
  validateEnvValue, writeEnvFileAtomic, type EnvClass, type EnvItem, type EnvType,
} from "./runtime-config.ts";

export class EnvError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export interface AdminEnvItem {
  key: string;
  label: string;
  group: string;
  cls: EnvClass;
  type: EnvType;
  secret: boolean;
  default?: string;
  min?: number;
  max?: number;
  options?: string[];
  source: "database" | "file" | "env" | "credentials" | "default" | "unset";
  configured: boolean;
  /** Effective value for non-secret keys; null for secrets. */
  value: string | null;
  /** Restart-class: value stored in the config file (non-secret only). */
  fileValue: string | null;
  dbSet: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  loaded: Array<{ process: string; online: boolean; loaded: boolean; value: string | null }>;
}

export interface AdminEnvProcess {
  name: string;
  online: boolean;
  pid: number;
  startedAt: string;
  heartbeatAt: string;
  loadedVersion: number;
}

export interface AdminEnvView {
  version: number;
  masterKey: { configured: boolean; valid: boolean; error?: string };
  groups: Array<{ id: string; label: string; items: AdminEnvItem[] }>;
  processes: AdminEnvProcess[];
}

export interface AdminEnvChange {
  key: string;
  secret: boolean;
  cls: EnvClass;
  change: "set" | "clear" | "modified" | "none";
  before?: string | null;
  after?: string | null;
}

export interface AdminEnvHistoryRow {
  id: number;
  createdAt: string;
  actor: string;
  action: string;
  reason: string | null;
  targetId: number | null;
  changes: AdminEnvChange[];
}

export interface AdminEnvSaveResult {
  version: number;
  runtimeChanged: number;
  restartChanged: number;
  needsRestart: boolean;
  snapshotApplied: boolean;
}

/** A stored change: before/after are relative to the storage (database override, or file value). */
interface StoredChange {
  key: string;
  secret: boolean;
  cls: EnvClass;
  /** null = absent, "" = explicitly cleared, otherwise plain value (encrypted when secret). */
  before: string | null;
  after: string | null;
}

const PROCESS_NAMES = ["api", "worker"] as const;
const ONLINE_MS = 3 * 60_000;

function encodeStored(item: EnvItem, state: string | null): string | null {
  if (state === null || state === "") return state;
  return item.secret ? encryptSecret(state) : state;
}

function decodeStored(item: EnvItem, stored: string | null): string | null {
  if (stored === null || stored === "") return stored;
  return item.secret ? decryptSecret(stored) : stored;
}

function changeName(before: string | null, after: string | null): AdminEnvChange["change"] {
  if (before === after) return "none";
  const wasSet = before !== null && before !== "";
  const isSet = after !== null && after !== "";
  if (!isSet) return "clear";
  if (!wasSet) return "set";
  return "modified";
}

function maskChanges(changes: StoredChange[]): AdminEnvChange[] {
  return changes.map((c) => {
    const change = changeName(c.before, c.after);
    if (c.secret) return { key: c.key, secret: true, cls: c.cls, change };
    return { key: c.key, secret: false, cls: c.cls, change, before: c.before, after: c.after };
  });
}

function logWarn(msg: string, err?: unknown) {
  console.warn(JSON.stringify({ level: "warn", msg, ...(err !== undefined ? { err: logError(err) } : {}) }));
}

// ---------- snapshot and process state ----------

async function decryptRows(rows: Array<{ key: string; value: string; is_secret: boolean }>): Promise<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const row of rows) {
    const item = ENV_BY_KEY.get(row.key);
    if (!item) continue;
    if (row.is_secret && row.value !== "") {
      try {
        values[row.key] = decryptSecret(row.value);
      } catch (error) {
        logWarn(`runtime config secret ${row.key} could not be decrypted`, error);
      }
    } else {
      values[row.key] = row.value;
    }
  }
  return values;
}

export async function reloadRuntimeConfig(): Promise<{ version: number; values: Record<string, string> }> {
  const [rows, [versionRow]] = await Promise.all([
    sql<{ key: string; value: string; is_secret: boolean }[]>`SELECT key, value, is_secret FROM admin_console_runtime_config WHERE key = ANY(${[...ENV_KEYS]}::text[])`,
    sql<{ version: number }[]>`SELECT coalesce(max(id), 0)::bigint AS version FROM admin_console_env_history`,
  ]);
  const values = await decryptRows(rows);
  const version = Number(versionRow?.version ?? 0);
  applyRuntimeConfigSnapshot(values, version);
  return { version, values };
}

/** What restart-class keys this process has loaded from its environment / credential files. */
function loadedRestartSnapshot(): Record<string, { hash: string; configured: boolean; value?: string }> {
  const out: Record<string, { hash: string; configured: boolean; value?: string }> = {};
  for (const item of ENV_ITEMS) {
    if (item.cls !== "restart") continue;
    const value = process.env[item.key] || (item.credentialGroup ? readCredentialFile(item.credentialGroup)[item.key] : undefined) || "";
    out[item.key] = { hash: sha256(value), configured: value !== "", ...(item.secret ? {} : { value }) };
  }
  return out;
}

async function registerProcess(role: string, loadedVersion: number): Promise<void> {
  const restart = loadedRestartSnapshot();
  await sql`
    INSERT INTO admin_console_processes (name, pid, started_at, heartbeat_at, loaded_version, loaded_restart)
    VALUES (${role}, ${process.pid}, now(), now(), ${loadedVersion}, ${sql.json(restart as never)})
    ON CONFLICT (name) DO UPDATE SET pid = EXCLUDED.pid, started_at = now(), heartbeat_at = now(),
      loaded_version = EXCLUDED.loaded_version, loaded_restart = EXCLUDED.loaded_restart`;
}

async function beatProcess(role: string, loadedVersion: number): Promise<void> {
  await sql`UPDATE admin_console_processes SET heartbeat_at = now(), loaded_version = ${loadedVersion} WHERE name = ${role}`;
}

/**
 * Loads the snapshot once, then checks the history version every 2s and reloads on change. Also keeps
 * this process's registered config state fresh for the admin page. Never throws: on failure it marks
 * the first load as failed (safety valves read closed) and keeps retrying.
 */
export async function startRuntimeConfig(role: (typeof PROCESS_NAMES)[number]): Promise<() => Promise<void>> {
  let stopped = false;
  let registered = false;
  let currentVersion = 0;
  let loaded = false;
  let lastBeat = 0;
  let warnedAt = 0;
  const warn = (error: unknown) => {
    if (Date.now() - warnedAt > 60_000) {
      warnedAt = Date.now();
      logWarn(`runtime config load failed (${role})`, error);
    }
  };
  const load = async (): Promise<void> => {
    const snap = await reloadRuntimeConfig();
    currentVersion = snap.version;
    loaded = true;
    if (!registered) {
      await registerProcess(role, snap.version);
      registered = true;
      lastBeat = Date.now();
    }
  };
  try {
    await load();
  } catch (error) {
    markRuntimeConfigFailure();
    warn(error);
  }
  const timer = setInterval(() => {
    if (stopped) return;
    void (async () => {
      try {
        const [row] = await sql<{ version: number }[]>`SELECT coalesce(max(id), 0)::bigint AS version FROM admin_console_env_history`;
        const version = Number(row?.version ?? 0);
        if (!loaded || version !== currentVersion) {
          await load();
          await beatProcess(role, currentVersion);
          lastBeat = Date.now();
        } else if (Date.now() - lastBeat > 30_000) {
          await beatProcess(role, version);
          lastBeat = Date.now();
        }
      } catch (error) {
        markRuntimeConfigFailure();
        warn(error);
      }
    })();
  }, 2_000);
  timer.unref();
  return async () => {
    stopped = true;
    clearInterval(timer);
  };
}

// ---------- reads ----------

interface RuntimeRow {
  key: string;
  value: string;
  is_secret: boolean;
  version: number;
  updated_by: string;
  updated_at: Date;
}

async function runtimeRows(db: Db = sql): Promise<Map<string, RuntimeRow>> {
  const rows = await db<RuntimeRow[]>`SELECT key, value, is_secret, version, updated_by, updated_at FROM admin_console_runtime_config WHERE key = ANY(${[...ENV_KEYS]}::text[])`;
  return new Map(rows.map((r) => [r.key, r]));
}

function credentialFileLookup(key: string): { group: string; value: string } | null {
  for (const group of ["models", "collectors", "integrations", "auth"] as const) {
    const value = readCredentialFile(group)[key];
    if (value !== undefined && value !== "") return { group, value };
  }
  return null;
}

function fileValueFor(item: EnvItem): string | null {
  const file = envFileTarget(item);
  const value = parseEnvFile(file)[item.key];
  return value !== undefined && value !== "" ? value : null;
}

interface ProcessRow {
  name: string;
  pid: number;
  started_at: Date;
  heartbeat_at: Date;
  loaded_version: number;
  loaded_restart: Record<string, { hash?: string; value?: string; configured?: boolean }>;
}

async function processRows(db: Db = sql): Promise<Map<string, ProcessRow>> {
  const rows = await db<ProcessRow[]>`SELECT name, pid, started_at, heartbeat_at, loaded_version, loaded_restart FROM admin_console_processes`;
  return new Map(rows.map((r) => [r.name, r]));
}

function onlineOf(row: ProcessRow | undefined, now: number): boolean {
  return !!row && now - new Date(row.heartbeat_at).getTime() <= ONLINE_MS;
}

export async function envViewModel(): Promise<AdminEnvView> {
  const [rows, processes, [versionRow]] = await Promise.all([
    runtimeRows(),
    processRows(),
    sql<{ version: number }[]>`SELECT coalesce(max(id), 0)::bigint AS version FROM admin_console_env_history`,
  ]);
  const now = Date.now();
  const processList: AdminEnvProcess[] = [...processes.values()].map((p) => ({
    name: p.name,
    online: onlineOf(p, now),
    pid: p.pid,
    startedAt: new Date(p.started_at).toISOString(),
    heartbeatAt: new Date(p.heartbeat_at).toISOString(),
    loadedVersion: Number(p.loaded_version),
  })).sort((a, b) => a.name.localeCompare(b.name));

  const groups = ENV_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    items: group.items.map((item): AdminEnvItem => {
      const base = {
        key: item.key, label: item.label, group: item.group, cls: item.cls, type: item.type, secret: item.secret,
        ...(envItemDefault(item) !== undefined ? { default: envItemDefault(item) } : {}),
        ...(item.min !== undefined ? { min: item.min } : {}),
        ...(item.max !== undefined ? { max: item.max } : {}),
        ...(item.options ? { options: item.options } : {}),
        loaded: [] as AdminEnvItem["loaded"],
      };
      if (item.cls === "runtime") {
        const row = rows.get(item.key);
        const rowPlain = row ? (row.is_secret && row.value !== "" ? undefined : row.value) : undefined;
        const envValue = process.env[item.key] || null;
        const cred = credentialFileLookup(item.key);
        const fallback = envItemDefault(item);
        let source: AdminEnvItem["source"];
        let configured: boolean;
        let value: string | null;
        if (row) {
          configured = rowPlain !== "";
          if (configured) {
            source = "database";
            value = item.secret ? null : (rowPlain ?? "");
          } else if (fallback !== undefined) {
            source = "default";
            value = item.secret ? null : fallback;
          } else {
            source = "unset";
            value = item.secret ? null : "";
          }
        } else if (envValue) {
          source = "env";
          configured = true;
          value = item.secret ? null : envValue;
        } else if (cred) {
          source = "credentials";
          configured = true;
          value = item.secret ? null : cred.value;
        } else if (fallback !== undefined) {
          source = "default";
          configured = false;
          value = item.secret ? null : fallback;
        } else {
          source = "unset";
          configured = false;
          value = item.secret ? null : "";
        }
        return {
          ...base,
          source, configured, value,
          fileValue: null,
          dbSet: !!row,
          updatedAt: row ? new Date(row.updated_at).toISOString() : null,
          updatedBy: row ? row.updated_by : null,
        };
      }
      const fileValue = fileValueFor(item);
      const envValue = process.env[item.key] || null;
      const fallback = envItemDefault(item);
      const source: AdminEnvItem["source"] = fileValue ? "file" : envValue ? "env" : fallback !== undefined ? "default" : "unset";
      const configured = !!(fileValue || envValue);
      const effective = fileValue ?? envValue ?? fallback ?? "";
      const expectedHash = sha256(effective);
      const loaded = PROCESS_NAMES.map((name) => {
        const row = processes.get(name);
        const entry = row?.loaded_restart?.[item.key];
        return {
          process: name,
          online: onlineOf(row, now),
          loaded: !!entry && entry.hash === expectedHash,
          value: item.secret ? null : (entry?.value ?? null),
        };
      });
      return {
        ...base,
        source, configured,
        value: item.secret ? null : effective,
        fileValue: item.secret ? null : fileValue,
        dbSet: false,
        updatedAt: null,
        updatedBy: null,
        loaded,
      };
    }),
  }));
  return {
    version: Number(versionRow?.version ?? 0),
    masterKey: masterKeyStatus(),
    groups,
    processes: processList,
  };
}

export async function envHistory(limit = 50): Promise<AdminEnvHistoryRow[]> {
  const rows = await sql<{ id: number; actor: string; action: string; reason: string | null; target_id: number | null; changes: StoredChange[]; created_at: Date }[]>`
    SELECT id, actor, action, reason, target_id, changes, created_at FROM admin_console_env_history ORDER BY id DESC LIMIT ${limit}`;
  return rows.map((row) => ({
    id: Number(row.id),
    createdAt: new Date(row.created_at).toISOString(),
    actor: row.actor,
    action: row.action,
    reason: row.reason,
    targetId: row.target_id === null ? null : Number(row.target_id),
    changes: maskChanges(row.changes ?? []),
  }));
}

// ---------- writes ----------

export type EnvChangeInput = { value?: string; clear?: boolean };

interface PlannedChange {
  item: EnvItem;
  /** before/after: relative to storage; null absent, "" cleared. */
  before: string | null;
  after: string | null;
}

/** Validates the requested change payload and returns desired states per key. */
function normalizeChanges(
  changes: Record<string, EnvChangeInput>,
): Map<string, { item: EnvItem; clear: boolean; value: string | null }> {
  const entries = Object.entries(changes);
  if (!entries.length) throw new EnvError(400, "没有要保存的改动");
  const out = new Map<string, { item: EnvItem; clear: boolean; value: string | null }>();
  for (const [key, change] of entries) {
    if (FORBIDDEN_ENV_KEYS.has(key) || /^(?:DEV_AUTH_|POSTGRES_)/.test(key)) {
      throw new EnvError(400, `不允许在后台修改 ${key}`);
    }
    const item = ENV_BY_KEY.get(key);
    if (!item || !ENV_KEYS.has(key)) throw new EnvError(400, `不在可编辑清单：${key}`);
    if (!change || typeof change !== "object") throw new EnvError(400, `${key} 的改动格式不正确`);
    if (change.clear === true) {
      out.set(key, { item, clear: true, value: null });
      continue;
    }
    if (typeof change.value !== "string") throw new EnvError(400, `${key} 缺少值`);
    if (item.secret && change.value === "") {
      // Blank secret input means "leave unchanged".
      continue;
    }
    if (change.value === "") {
      out.set(key, { item, clear: true, value: null });
      continue;
    }
    const error = validateEnvValue(item, change.value);
    if (error) throw new EnvError(400, `${key}：${error}`);
    out.set(key, { item, clear: false, value: change.value });
  }
  return out;
}

/** Cross-key checks: preset models need their provider key; clearing a provider key used by a step is refused. */
function checkDependencies(
  desired: Map<string, { item: EnvItem; clear: boolean; value: string | null }>,
  configured: (key: string) => boolean,
  currentOverride: (key: string) => string | undefined,
): void {
  const closingValve = [...desired.entries()].some(([key, c]) => VALVE_KEYS.has(key) && (c.clear || c.value === "false"));
  if (closingValve) return;
  const pending = new Map<string, boolean>();
  for (const [key, c] of desired) pending.set(key, !c.clear && !!c.value && c.value !== "");
  const isConfigured = (key: string) => pending.has(key) ? pending.get(key)! : configured(key);
  for (const [key, c] of desired) {
    const item = c.item;
    if (item.type === "model" && !c.clear && c.value) {
      const preset = presetNamed(c.value);
      if (preset && !isConfigured(preset.apiKeyEnv)) {
        throw new EnvError(400, `${key} 选了预设 ${c.value}，需要同时配置 ${preset.apiKeyEnv}`);
      }
    }
  }
  const cleared = [...desired.values()].filter((c) => c.clear && c.item.secret);
  if (!cleared.length) return;
  for (const c of cleared) {
    for (const modelItem of ENV_ITEMS) {
      if (modelItem.type !== "model") continue;
      if (desired.has(modelItem.key)) continue;
      const currentModel = currentOverride(modelItem.key) ?? process.env[modelItem.key] ?? undefined;
      const preset = currentModel ? presetNamed(currentModel) : undefined;
      if (preset?.apiKeyEnv === c.item.key) {
        throw new EnvError(400, `清除 ${c.item.key} 前请先改掉 ${modelItem.key} 使用的预设 ${currentModel}`);
      }
    }
  }
}

async function buildDbState(db: Db): Promise<{
  rows: Map<string, RuntimeRow>;
  plain: Map<string, string | null>;
  version: number;
}> {
  const [rows, [versionRow]] = await Promise.all([
    runtimeRows(db),
    db<{ version: number }[]>`SELECT coalesce(max(id), 0)::bigint AS version FROM admin_console_env_history`,
  ]);
  const plain = new Map<string, string | null>();
  for (const [key, row] of rows) {
    const item = ENV_BY_KEY.get(key);
    if (!item) continue;
    if (row.value === "") plain.set(key, "");
    else if (row.is_secret) {
      try {
        plain.set(key, decryptSecret(row.value));
      } catch {
        // Keep the stored ciphertext untouched; before value is unknown for history.
        plain.set(key, row.value);
      }
    } else plain.set(key, row.value);
  }
  return { rows, plain, version: Number(versionRow?.version ?? 0) };
}

function fileState(keys: string[]): Map<string, { file: string; text: string; values: Record<string, string> }> {
  const out = new Map<string, { file: string; text: string; values: Record<string, string> }>();
  for (const key of keys) {
    const item = ENV_BY_KEY.get(key);
    if (!item || item.cls !== "restart") continue;
    const file = envFileTarget(item);
    const entry = out.get(file) ?? { file, text: existsSync(file) ? readFileSync(file, "utf8") : "", values: parseEnvFile(file) };
    out.set(file, entry);
  }
  return out;
}

function writeFilesOrRestore(updates: Map<string, string>, files: Map<string, { file: string; text: string }>): void {
  const written: Array<{ file: string; previous: string; existed: boolean }> = [];
  try {
    for (const [file, nextText] of updates) {
      const info = files.get(file)!;
      if (info.text === nextText) continue;
      try {
        const result = writeEnvFileAtomic(file, nextText);
        written.push({ file, previous: result.previous, existed: result.existed });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const reason = code === "EACCES" || code === "EPERM" ? "没有写入权限（容器里请确认挂载了可写的 .env 或凭据目录，且属主可写）"
          : code === "EROFS" ? "文件系统只读（请把 .env 或凭据目录以可写方式挂载进 api 容器）"
          : code === "ENOENT" ? "目录不存在（请确认挂载了配置目录）"
          : String((error as Error).message);
        throw new EnvError(503, `无法写入配置文件 ${file}：${reason}。也可以手动修改后重启 API 和 worker。`);
      }
    }
  } catch (error) {
    for (const item of written.reverse()) {
      try {
        if (item.existed) writeFileSync(item.file, item.previous, { mode: 0o600 });
        else if (existsSync(item.file)) rmSync(item.file);
      } catch (restoreError) {
        logWarn(`failed to restore ${item.file}`, restoreError);
      }
    }
    throw error;
  }
}

function applyChangePlan(
  plan: PlannedChange[],
  files: Map<string, { file: string; text: string; values: Record<string, string> }>,
): { fileUpdates: Map<string, string>; stored: StoredChange[] } {
  const stored: StoredChange[] = [];
  const updatesByFile = new Map<string, Record<string, string | null>>();
  for (const change of plan) {
    if (change.before === change.after) continue;
    stored.push({
      key: change.item.key, secret: change.item.secret, cls: change.item.cls,
      before: encodeStored(change.item, change.before), after: encodeStored(change.item, change.after),
    });
    if (change.item.cls !== "restart") continue;
    const file = envFileTarget(change.item);
    const updates = updatesByFile.get(file) ?? {};
    updates[change.item.key] = change.after === null || change.after === "" ? null : change.after;
    updatesByFile.set(file, updates);
  }
  const fileUpdates = new Map<string, string>();
  for (const [file, updates] of updatesByFile) {
    const info = files.get(file);
    if (!info) continue;
    fileUpdates.set(file, updateEnvFileText(info.text, updates));
  }
  return { fileUpdates, stored };
}

async function applyDatabasePlan(db: Db, plan: PlannedChange[], actor: string): Promise<void> {
  for (const change of plan) {
    if (change.before === change.after || change.item.cls !== "runtime") continue;
    const item = change.item;
    if (change.after === null) {
      await db`DELETE FROM admin_console_runtime_config WHERE key = ${item.key}`;
      continue;
    }
    if (change.after === "") {
      await db`INSERT INTO admin_console_runtime_config (key, value, is_secret, version, updated_by) VALUES (${item.key}, '', ${item.secret}, 1, ${actor})
        ON CONFLICT (key) DO UPDATE SET value = '', is_secret = ${item.secret}, version = admin_console_runtime_config.version + 1, updated_by = ${actor}, updated_at = now()`;
    } else {
      const stored = item.secret ? encryptSecret(change.after) : change.after;
      await db`INSERT INTO admin_console_runtime_config (key, value, is_secret, version, updated_by) VALUES (${item.key}, ${stored}, ${item.secret}, 1, ${actor})
        ON CONFLICT (key) DO UPDATE SET value = ${stored}, is_secret = ${item.secret}, version = admin_console_runtime_config.version + 1, updated_by = ${actor}, updated_at = now()`;
    }
  }
}

function requireMasterKeyForSecrets(plan: PlannedChange[]): void {
  const needsEncryption = plan.some((c) => c.item.secret && c.before !== c.after
    && ((c.after !== null && c.after !== "") || (c.before !== null && c.before !== "" && c.item.cls === "runtime")));
  if (!needsEncryption) return;
  const status = masterKeyStatus();
  if (!status.valid) throw new EnvError(400, status.error ?? "未配置 ADMIN_CONFIG_SECRET");
}

async function ensureFreshVersion(version: number): Promise<void> {
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) throw new EnvError(400, "版本号不正确");
}

async function reloadAfterWrite(runtimeChanged: boolean): Promise<boolean> {
  if (!runtimeChanged) return true;
  try {
    await reloadRuntimeConfig();
    return true;
  } catch (error) {
    logWarn("runtime config snapshot reload after save failed", error);
    markRuntimeConfigFailure();
    return false;
  }
}

function auditChanges(stored: StoredChange[]): { changes: AdminEnvChange[] } {
  return { changes: maskChanges(stored) };
}

function configuredLookup(dbRows: Map<string, RuntimeRow>): (key: string) => boolean {
  return (key: string) => {
    const item = ENV_BY_KEY.get(key);
    if (!item) return false;
    if (item.cls === "runtime") {
      const row = dbRows.get(key);
      if (row) return row.value !== "";
      if (process.env[key]) return true;
      return !!credentialFileLookup(key);
    }
    if (fileValueFor(item)) return true;
    return !!process.env[key];
  };
}

export async function saveEnv(
  input: { version: number; reason?: string; changes: Record<string, EnvChangeInput> },
  actor: string,
): Promise<AdminEnvSaveResult> {
  await ensureFreshVersion(input.version);
  const reason = input.reason?.trim() ? input.reason.trim().slice(0, 500) : null;
  const desired = normalizeChanges(input.changes ?? {});
  if (!desired.size) throw new EnvError(400, "没有要保存的改动");

  const restartKeys = [...desired.keys()].filter((k) => desired.get(k)!.item.cls === "restart");

  let stored: StoredChange[] = [];
  let runtimeChanged = 0;
  let restartChanged = 0;
  let newVersion = input.version;

  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('admin-console-env'))`;
    const state = await buildDbState(tx);
    if (state.version !== input.version) throw new Conflict("配置已被其他修改，请刷新后再试");
    const currentOverride = (key: string): string | undefined => {
      if (!state.rows.has(key)) return undefined;
      const plain = state.plain.get(key);
      return plain === null || plain === undefined ? "" : plain;
    };
    checkDependencies(desired, configuredLookup(state.rows), currentOverride);
    const files = fileState(restartKeys);
    const plan: PlannedChange[] = [];
    for (const [key, c] of desired) {
      const item = c.item;
      if (item.cls === "runtime") {
        const before = state.rows.has(key) ? (state.plain.get(key) ?? "") : null;
        const after = c.clear ? "" : c.value;
        plan.push({ item, before, after });
      } else {
        const file = envFileTarget(item);
        const current = files.get(file)?.values[key];
        const before = current !== undefined && current !== "" ? current : null;
        const after = c.clear ? null : c.value;
        plan.push({ item, before, after });
      }
    }
    requireMasterKeyForSecrets(plan);
    const { fileUpdates, stored: changes } = applyChangePlan(plan, files);
    stored = changes;
    if (!stored.length) return;
    await applyDatabasePlan(tx, plan, actor);
    writeFilesOrRestore(fileUpdates, files);
    const [history] = await tx<{ id: number }[]>`
      INSERT INTO admin_console_env_history (actor, action, reason, target_id, changes)
      VALUES (${actor}, 'update', ${reason}, null, ${tx.json(stored as never)}) RETURNING id`;
    newVersion = Number(history!.id);
    runtimeChanged = plan.filter((p) => p.item.cls === "runtime" && p.before !== p.after).length;
    restartChanged = plan.filter((p) => p.item.cls === "restart" && p.before !== p.after).length;
    await audit(actor, "env.update", "settings:env", reason, { changes: [] }, auditChanges(stored), { db: tx });
  });

  if (!stored.length) {
    return { version: newVersion, runtimeChanged: 0, restartChanged: 0, needsRestart: false, snapshotApplied: true };
  }
  const snapshotApplied = await reloadAfterWrite(runtimeChanged > 0);
  return { version: newVersion, runtimeChanged, restartChanged, needsRestart: restartChanged > 0, snapshotApplied };
}

export async function rollbackEnv(
  input: { version: number; historyId: number; reason?: string },
  actor: string,
): Promise<AdminEnvSaveResult> {
  await ensureFreshVersion(input.version);
  const targetId = Number(input.historyId);
  if (!Number.isInteger(targetId) || targetId <= 0) throw new EnvError(400, "要回滚的记录不正确");
  const reason = input.reason?.trim() ? input.reason.trim().slice(0, 500) : null;
  let stored: StoredChange[] = [];
  let runtimeChanged = 0;
  let restartChanged = 0;
  let newVersion = input.version;

  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('admin-console-env'))`;
    const state = await buildDbState(tx);
    if (state.version !== input.version) throw new Conflict("配置已被其他修改，请刷新后再试");
    const [target] = await tx<{ id: number; changes: StoredChange[] }[]>`SELECT id, changes FROM admin_console_env_history WHERE id = ${targetId}`;
    if (!target) throw new EnvError(404, "找不到要回滚的记录");
    const restartKeys = (target.changes ?? []).map((c) => c.key).filter((k) => ENV_BY_KEY.get(k)?.cls === "restart");
    const files = fileState(restartKeys);
    const plan: PlannedChange[] = [];
    for (const change of target.changes ?? []) {
      const item = ENV_BY_KEY.get(change.key);
      if (!item) throw new EnvError(400, `历史记录里的参数 ${change.key} 已不在可编辑清单`);
      let restore: string | null;
      try {
        restore = decodeStored(item, change.before);
      } catch {
        throw new EnvError(400, `无法用当前 ADMIN_CONFIG_SECRET 解密历史记录里的 ${change.key}，不能回滚这一项`);
      }
      if (item.cls === "runtime") {
        const before = state.rows.has(item.key) ? (state.plain.get(item.key) ?? "") : null;
        // Recorded null means there was no database override; delete the row to restore the environment fallback.
        plan.push({ item, before, after: restore });
      } else {
        const file = envFileTarget(item);
        const current = files.get(file)?.values[item.key];
        const before = current !== undefined && current !== "" ? current : null;
        plan.push({ item, before, after: restore });
      }
    }
    requireMasterKeyForSecrets(plan);
    const { fileUpdates, stored: changes } = applyChangePlan(plan, files);
    stored = changes;
    if (!stored.length) return;
    await applyDatabasePlan(tx, plan, actor);
    writeFilesOrRestore(fileUpdates, files);
    const [history] = await tx<{ id: number }[]>`
      INSERT INTO admin_console_env_history (actor, action, reason, target_id, changes)
      VALUES (${actor}, 'rollback', ${reason}, ${targetId}, ${tx.json(stored as never)}) RETURNING id`;
    newVersion = Number(history!.id);
    runtimeChanged = plan.filter((p) => p.item.cls === "runtime" && p.before !== p.after).length;
    restartChanged = plan.filter((p) => p.item.cls === "restart" && p.before !== p.after).length;
    await audit(actor, "env.rollback", "settings:env", reason, { changes: [] }, { targetId, ...auditChanges(stored) }, { db: tx });
  });

  if (!stored.length) {
    return { version: newVersion, runtimeChanged: 0, restartChanged: 0, needsRestart: false, snapshotApplied: true };
  }
  const snapshotApplied = await reloadAfterWrite(runtimeChanged > 0);
  return { version: newVersion, runtimeChanged, restartChanged, needsRestart: restartChanged > 0, snapshotApplied };
}
