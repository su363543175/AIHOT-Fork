// Runtime configuration shared by the API and the worker: the editable keys, their validation and
// defaults, the in-process snapshot refreshed from the database, and the secret/file helpers.
// Reading order is database override -> environment / credential file -> code default. The admin
// console module writes the database rows and config files (runtime-config-store.ts).
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { ALERTS, DEPLOYMENT } from "@aihot/site";
import { DEFAULTS, PRESETS } from "@aihot/site/models";
import type { ModelPreset } from "@aihot/contracts/site-config";

export type EnvClass = "runtime" | "restart";
export type EnvType = "boolean" | "int" | "number" | "string" | "url" | "json" | "enum" | "hosts" | "urls" | "model" | "hex32";

export interface EnvItem {
  key: string;
  /** Chinese description shown in the admin, matching .env.example. */
  label: string;
  group: string;
  cls: EnvClass;
  type: EnvType;
  /** Secret values are encrypted at rest, never returned by the admin API. */
  secret: boolean;
  default?: string;
  min?: number;
  max?: number;
  options?: string[];
  /** Credential group whose file holds the value (restart keys read through credential()). */
  credentialGroup?: "auth" | "models" | "collectors" | "integrations";
}

export interface EnvGroup {
  id: string;
  label: string;
  items: EnvItem[];
}

type EnvItemInput = Omit<EnvItem, "cls" | "secret"> & { secret?: boolean };
const runtime = (item: EnvItemInput): EnvItem => ({ secret: false, ...item, cls: "runtime" });
const restart = (item: EnvItemInput): EnvItem => ({ secret: false, ...item, cls: "restart" });

const MODEL_KEYS = [
  "PREFILTER_MODEL", "SCORE_MODEL", "UNDERSTAND_MODEL", "SUMMARIZE_MODEL", "WORDING_MODEL", "STRUCTURE_MODEL",
  "GROUP_MODEL", "DIGEST_MODEL", "REPORT_MODEL", "TRANSLATE_MODEL", "FEEDBACK_MODEL",
] as const;

const VALVE_KEYS = new Set([
  "COLLECT_ENABLED", "MODEL_CALLS_ENABLED", "FEISHU_CONTENT_PUSH_ENABLED", "FEISHU_INTERNAL_ENABLED",
  "DINGTALK_CONTENT_PUSH_ENABLED", "INDEXNOW_SUBMIT_ENABLED", "BAIDU_PUSH_ENABLED", "WXFEED_COLLECT_ENABLED",
]);

/** Keys the admin must never show or edit (deployment shape or safety boundaries). */
export const FORBIDDEN_ENV_KEYS: ReadonlySet<string> = new Set([
  "DATABASE_URL", "NODE_ENV", "PORT", "API_PORT", "API_BASE_URL", "SITE_DOMAIN", "AIHOT_DATA_DIR",
  "AIHOT_CREDENTIALS_DIR", "ALLOW_PRIVATE_NETWORK_FETCH",
]);

const SPECIFIC_GROUPS: EnvGroup[] = [
  {
    id: "site",
    label: "站点与密钥",
    items: [
      restart({ key: "SITE_URL", label: "网站对外的地址：生成的链接、RSS、分享图、MCP 都用它", group: "site", type: "url" }),
      restart({ key: "SESSION_SECRET", label: "会话签名密钥（随机字符）", group: "site", type: "string", secret: true, credentialGroup: "auth" }),
      restart({ key: "IMG_PROXY_SIGN_SECRET", label: "图片代理签名密钥（随机字符）", group: "site", type: "string", secret: true, credentialGroup: "auth" }),
    ],
  },
  {
    id: "models",
    label: "模型",
    items: [
      runtime({ key: "LLM_BASE_URL", label: "模型接口地址（OpenAI 兼容）", group: "models", type: "url" }),
      runtime({ key: "LLM_API_KEY", label: "模型 API Key", group: "models", type: "string", secret: true }),
      runtime({ key: "LLM_MODEL", label: "默认模型名", group: "models", type: "string" }),
      runtime({ key: "LLM_EXTRA_JSON", label: "服务商特有的请求参数（JSON 对象），如关掉思考模式", group: "models", type: "json" }),
      runtime({ key: "LLM_VISION", label: "模型能看图（精选内容标题摘要会参考首图）", group: "models", type: "boolean", default: "false" }),
      runtime({ key: "LLM_JSON_MODE", label: "服务支持 JSON 模式（response_format）；不支持时设为 false", group: "models", type: "boolean", default: "true" }),
      runtime({ key: "LLM_REASONING_TOKENS", label: "推理模型额外预留的输出额度（非负整数，不填为 0）", group: "models", type: "int", min: 0, max: 1_000_000 }),
    ],
  },
  {
    id: "vectors",
    label: "向量",
    items: [
      runtime({ key: "EMBEDDING_BASE_URL", label: "向量接口地址（OpenAI 兼容 /embeddings）", group: "vectors", type: "url" }),
      runtime({ key: "EMBEDDING_API_KEY", label: "向量接口 API Key", group: "vectors", type: "string", secret: true }),
      runtime({ key: "EMBEDDING_MODEL", label: "向量模型名", group: "vectors", type: "string" }),
      runtime({ key: "EMBEDDING_DIMS", label: "向量维度（不填：自配接口取服务返回，百炼默认 256）", group: "vectors", type: "int", min: 0, max: 8192 }),
      runtime({ key: "DASHSCOPE_BASE_URL", label: "阿里云百炼接口地址", group: "vectors", type: "url" }),
      runtime({ key: "DASHSCOPE_API_KEY", label: "阿里云百炼 API Key（也用于 qwen 系列步骤模型）", group: "vectors", type: "string", secret: true }),
    ],
  },
  {
    id: "steps",
    label: "分步模型",
    items: [
      ...MODEL_KEYS.map((key) => runtime({ key, label: `${key.replace("_MODEL", "")} 这一步用的模型预设名（不填用 default）`, group: "steps", type: "model" as const, options: ["default", ...Object.keys(PRESETS)] })),
      runtime({ key: "DEEPSEEK_BASE_URL", label: "DeepSeek 接口地址（deepseek 预设用）", group: "steps", type: "url" }),
      runtime({ key: "DEEPSEEK_API_KEY", label: "DeepSeek API Key（deepseek 预设用）", group: "steps", type: "string", secret: true }),
      runtime({ key: "ZHIPU_BASE_URL", label: "智谱接口地址（glm 预设用）", group: "steps", type: "url" }),
      runtime({ key: "ZHIPU_API_KEY", label: "智谱 API Key（glm 预设用）", group: "steps", type: "string", secret: true }),
      runtime({ key: "XIAOMI_MIMO_BASE_URL", label: "小米 MiMo 接口地址（mimo 预设用）", group: "steps", type: "url" }),
      runtime({ key: "XIAOMI_MIMO_API_KEY", label: "小米 MiMo API Key（mimo 预设用）", group: "steps", type: "string", secret: true }),
    ],
  },
  {
    id: "paid",
    label: "付费采集服务",
    items: [
      runtime({ key: "SOCIALDATA_API_KEY", label: "X（推特）账号采集：SocialData API Key", group: "paid", type: "string", secret: true }),
      runtime({ key: "JINA_API_KEY", label: "抓不到正文时浏览器渲染兜底：Jina Reader API Key", group: "paid", type: "string", secret: true }),
    ],
  },
  {
    id: "feishu",
    label: "飞书",
    items: [
      runtime({ key: "FEISHU_REPORT_WEBHOOK_URL", label: "飞书日报、周报、月报报告群 webhook 地址", group: "feishu", type: "url", secret: true }),
      runtime({ key: "FEISHU_PUSH_WEBHOOK_URL", label: "飞书内容群 webhook 地址", group: "feishu", type: "url", secret: true }),
      runtime({ key: "FEISHU_PUSH_MIRROR_WEBHOOK_URL", label: "飞书内容镜像群 webhook 地址", group: "feishu", type: "url", secret: true }),
      runtime({ key: "FEISHU_APP_ID", label: "飞书自建应用 App ID（告警、反馈转发用）", group: "feishu", type: "string" }),
      runtime({ key: "FEISHU_APP_SECRET", label: "飞书自建应用 App Secret", group: "feishu", type: "string", secret: true }),
      runtime({ key: "FEISHU_INTERNAL_CHAT_ID", label: "内部群 chat_id（告警、反馈转发）", group: "feishu", type: "string" }),
      runtime({ key: "FEISHU_ALERT_CHAT_ID", label: "告警专用群 chat_id", group: "feishu", type: "string" }),
      runtime({ key: "FEISHU_ALERT_WEBHOOK_URL", label: "告警文字群 webhook 地址（填了就不走应用和群 ID）", group: "feishu", type: "url", secret: true }),
    ],
  },
  {
    id: "dingtalk",
    label: "钉钉",
    items: [
      runtime({ key: "DINGTALK_PUSH_WEBHOOK_URL", label: "钉钉群自定义机器人 webhook 地址", group: "dingtalk", type: "url", secret: true }),
      runtime({ key: "DINGTALK_PUSH_SECRET", label: "钉钉机器人加签密钥（SEC 开头）", group: "dingtalk", type: "string", secret: true }),
    ],
  },
  {
    id: "wxfeed",
    label: "微信公众号采集",
    items: [
      runtime({ key: "WEREAD_COOKIE", label: "微信读书网页版 Cookie（wr_vid=...; wr_skey=...），浏览器登录 weread.qq.com 后从 /api/mp/cover 请求复制；管理页保存值优先于 WEREAD_COOKIE 环境变量", group: "wxfeed", type: "string", secret: true }),
    ],
  },
  {
    id: "other",
    label: "其他",
    items: [
      runtime({ key: "GITHUB_TOKEN", label: "读 GitHub 接口的 JSON 信源用（只读权限即可）", group: "other", type: "string", secret: true }),
      runtime({ key: "INGEST_TOKEN", label: "外部脚本推送内容（POST /api/ingest/items）用的 token，至少 16 位", group: "other", type: "string", secret: true }),
      runtime({ key: "WEBHOOK_HUB_URL", label: "告警自动处理服务地址（Webhook 中转站）", group: "other", type: "url", secret: true }),
      runtime({ key: "WEBHOOK_HUB_KEY", label: "Webhook 中转站密钥", group: "other", type: "string", secret: true }),
      runtime({ key: "INDEXNOW_KEY", label: "IndexNow key（32 位十六进制；同时作为站点根目录的验证文件）", group: "other", type: "hex32", secret: true }),
      runtime({ key: "BAIDU_PUSH_TOKEN", label: "百度普通收录 API 提交地址末尾的 token", group: "other", type: "string", secret: true }),
      runtime({ key: "ALERT_QUIET_MINUTES", label: "网站多久没有新内容就触发停止收录告警（分钟，默认 360）", group: "other", type: "int", min: 1, max: 1440 }),
      runtime({ key: "IMGPROXY_UPSTREAM_MB_PER_MINUTE", label: "图片代理每分钟最多从原站取多少 MB", group: "other", type: "number", min: 0, max: 1_000_000 }),
      runtime({ key: "IMGPROXY_UPSTREAM_GB_PER_DAY", label: "图片代理每天最多从原站取多少 GB", group: "other", type: "number", min: 0, max: 1_000_000 }),
      runtime({ key: "MCP_ALLOWED_HOSTS", label: "MCP 额外允许的访问域名，逗号分隔", group: "other", type: "hosts" }),
    ],
  },
  {
    id: "valves",
    label: "安全阀",
    items: [
      runtime({ key: "COLLECT_ENABLED", label: "采集信源（包括每天取信源图标）；写成 true 才打开", group: "valves", type: "boolean", default: "false" }),
      runtime({ key: "MODEL_CALLS_ENABLED", label: "调用模型；写成 true 才打开", group: "valves", type: "boolean", default: "false" }),
      runtime({ key: "FEISHU_CONTENT_PUSH_ENABLED", label: "飞书群推送（含报告群）；写成 true 才打开", group: "valves", type: "boolean", default: "false" }),
      runtime({ key: "FEISHU_INTERNAL_ENABLED", label: "飞书内部群告警、反馈转发和 Agent 中转；写成 true 才打开", group: "valves", type: "boolean", default: "false" }),
      runtime({ key: "DINGTALK_CONTENT_PUSH_ENABLED", label: "钉钉群推送；写成 true 才打开", group: "valves", type: "boolean", default: "false" }),
      runtime({ key: "INDEXNOW_SUBMIT_ENABLED", label: "每天把新页面提交给 IndexNow；写成 true 才打开", group: "valves", type: "boolean", default: "false" }),
      runtime({ key: "BAIDU_PUSH_ENABLED", label: "每小时把新出现的页面推给百度；写成 true 才打开", group: "valves", type: "boolean", default: "false" }),
      runtime({ key: "WXFEED_COLLECT_ENABLED", label: "站内微信公众号采集（wxfeed，走微信读书通道）；写成 true 才打开", group: "valves", type: "boolean", default: "false" }),
    ],
  },
  {
    id: "deploy",
    label: "部署相关",
    items: [
      restart({ key: "INGEST_RATE_LIMIT", label: "推送接口每个客户端每分钟最多推几次（0 交给代理限流）", group: "deploy", type: "int", min: 0, max: 100_000, default: "0" }),
      restart({ key: "EGRESS_PROXY_URL", label: "抓取海外信源走的代理地址", group: "deploy", type: "url" }),
      restart({ key: "EGRESS_DNS_UPSTREAMS", label: "走代理的域名用的 DoH 上游，逗号分隔", group: "deploy", type: "urls" }),
      restart({ key: "EGRESS_PIN_DNS", label: "先把域名解析并校验为公网地址再让代理连接；设为 false 由代理再解析", group: "deploy", type: "boolean", default: "true" }),
      restart({ key: "PRIVATE_FEED_HOSTS", label: "允许直连的自建内网信源主机名，逗号分隔", group: "deploy", type: "hosts" }),
      restart({ key: "LOG_LEVEL", label: "日志级别（默认 info）", group: "deploy", type: "enum", options: ["trace", "debug", "info", "warn", "error", "fatal", "silent"], default: "info" }),
      restart({ key: "DATABASE_POOL_MAX", label: "数据库连接池上限（默认 10）", group: "deploy", type: "int", min: 1, max: 100, default: "10" }),
      restart({ key: "AIHOT_RELEASE", label: "版本名：显示在运行页和 /api/health，升级后可确认进程已换新", group: "deploy", type: "string" }),
      restart({ key: "AIHOT_ENVIRONMENT", label: "环境名，默认按 NODE_ENV 取 production 或 development", group: "deploy", type: "string" }),
      restart({ key: "DB_BACKUP_STORE_SECRET_ID", label: "数据库备份对象存储 Secret ID", group: "deploy", type: "string", secret: true }),
      restart({ key: "DB_BACKUP_STORE_SECRET_KEY", label: "数据库备份对象存储 Secret Key", group: "deploy", type: "string", secret: true }),
      restart({ key: "DB_BACKUP_STORE_BUCKET", label: "数据库备份存储桶名", group: "deploy", type: "string" }),
      restart({ key: "DB_BACKUP_STORE_REGION", label: "数据库备份存储桶地域", group: "deploy", type: "string" }),
      restart({ key: "DB_BACKUP_STORE_DOMAIN", label: "数据库备份访问域名（带桶名，选填）", group: "deploy", type: "string" }),
    ],
  },
];

export const ENV_GROUPS: readonly EnvGroup[] = SPECIFIC_GROUPS;
export const ENV_ITEMS: readonly EnvItem[] = ENV_GROUPS.flatMap((g) => g.items);
export const ENV_BY_KEY: ReadonlyMap<string, EnvItem> = new Map(ENV_ITEMS.map((i) => [i.key, i]));
export const ENV_KEYS: ReadonlySet<string> = new Set(ENV_ITEMS.map((i) => i.key));
export { VALVE_KEYS };

/** The default a key has when neither the database nor the environment names it. */
export function envItemDefault(item: EnvItem): string | undefined {
  if (item.default !== undefined) return item.default;
  if (item.key === "ALERT_QUIET_MINUTES") return String(ALERTS.quietMinutes);
  if (item.key === "IMGPROXY_UPSTREAM_MB_PER_MINUTE") return DEPLOYMENT.imageUpstreamBudget ? String(DEPLOYMENT.imageUpstreamBudget.mbPerMinute) : undefined;
  if (item.key === "IMGPROXY_UPSTREAM_GB_PER_DAY") return DEPLOYMENT.imageUpstreamBudget ? String(DEPLOYMENT.imageUpstreamBudget.gbPerDay) : undefined;
  if (item.key === "LLM_MODEL") return "";
  if (item.key.endsWith("_MODEL") && item.type === "model") return DEFAULTS[item.key.replace("_MODEL", "").toLowerCase()] ?? "default";
  return undefined;
}

/** Validation for one editable value (empty clears separately). Returns an error message or null. */
export function validateEnvValue(item: EnvItem, value: string): string | null {
  if (value.length > 4096) return "值过长";
  if (value.includes("\n") || value.includes("\r")) return "不能包含换行";
  switch (item.type) {
    case "boolean":
      return value === "true" || value === "false" ? null : "只接受 true 或 false";
    case "int": {
      if (!/^-?\d+$/.test(value)) return "必须是整数";
      const n = Number(value);
      if (!Number.isSafeInteger(n)) return "整数超出范围";
      if (item.min !== undefined && n < item.min) return `不能小于 ${item.min}`;
      if (item.max !== undefined && n > item.max) return `不能大于 ${item.max}`;
      return null;
    }
    case "number": {
      if (!/^-?\d+(?:\.\d+)?$/.test(value)) return "必须是数字";
      const n = Number(value);
      if (!Number.isFinite(n)) return "必须是数字";
      if (item.min !== undefined && n < item.min) return `不能小于 ${item.min}`;
      if (item.max !== undefined && n > item.max) return `不能大于 ${item.max}`;
      return null;
    }
    case "url":
      try {
        const url = new URL(value);
        if (url.protocol !== "http:" && url.protocol !== "https:") return "必须是 http(s) 地址";
        if (url.username || url.password) return "地址里不能带用户名或密码";
        return null;
      } catch {
        return "必须是有效的 http(s) 地址";
      }
    case "urls": {
      const parts = value.split(",").map((v) => v.trim()).filter(Boolean);
      if (!parts.length) return "至少填一个地址";
      for (const part of parts) {
        const error = validateEnvValue({ ...item, type: "url" }, part);
        if (error) return `${part}：${error}`;
      }
      return null;
    }
    case "hosts": {
      const parts = value.split(",").map((v) => v.trim()).filter(Boolean);
      if (!parts.length) return "至少填一个主机名";
      for (const part of parts) {
        if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d+)?$/i.test(part)) return `主机名格式不正确：${part}`;
      }
      return null;
    }
    case "json":
      try {
        const parsed: unknown = JSON.parse(value);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "必须是 JSON 对象";
        return null;
      } catch {
        return "不是有效的 JSON";
      }
    case "enum":
      return item.options?.includes(value) ? null : `只能是 ${item.options?.join("、") ?? ""} 之一`;
    case "model":
      if (value === "default") return null;
      if (Object.hasOwn(PRESETS, value)) return null;
      return `未知模型预设，可选：default、${Object.keys(PRESETS).join("、")}`;
    case "hex32":
      return /^[0-9a-f]{32}$/.test(value) ? null : "必须是 32 位小写十六进制字符";
    case "string":
      return value.trim() ? null : "不能为空";
  }
}

/** The model preset a step-model value names, if any. */
export function presetNamed(value: string): ModelPreset | undefined {
  return value === "default" || !value ? undefined : PRESETS[value];
}

// ---------- in-process runtime snapshot ----------

let snapshot: { values: Map<string, string>; version: number } | null = null;
let phase: "idle" | "ok" | "failed" = "idle";

/** Replaces the in-process snapshot with the loaded database overrides (values already decrypted). */
export function applyRuntimeConfigSnapshot(values: Record<string, string>, version: number): void {
  snapshot = { values: new Map(Object.entries(values)), version };
  phase = "ok";
}

/** Marks a failed load: with no earlier successful snapshot, safety valves read as closed. */
export function markRuntimeConfigFailure(): void {
  if (phase === "idle") phase = "failed";
}

export function resetRuntimeConfigState(): void {
  snapshot = null;
  phase = "idle";
}

export function runtimeConfigPhase(): "idle" | "ok" | "failed" {
  return phase;
}

export function runtimeConfigVersion(): number | null {
  return snapshot?.version ?? null;
}

/** The database override for a key: undefined when no row exists, "" when explicitly cleared. */
export function runtimeOverride(name: string): string | undefined {
  return snapshot?.values.get(name);
}

/** Database override -> process environment -> undefined (so callers fall back to their default). */
export function runtimeEnv(name: string): string | undefined {
  const override = runtimeOverride(name);
  if (override !== undefined) return override === "" ? undefined : override;
  if (phase === "failed" && VALVE_KEYS.has(name)) return undefined;
  const value = process.env[name];
  return value === undefined || value === "" ? undefined : value;
}

export function runtimeBool(name: string, fallback = false): boolean {
  const value = runtimeEnv(name);
  if (value === undefined) return fallback;
  return value === "true";
}

export function runtimeInt(name: string, fallback: number): number {
  const value = runtimeEnv(name);
  if (value === undefined) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// ---------- credential and config files ----------

export const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

export function credentialsDir(): string | null {
  const dir = process.env.AIHOT_CREDENTIALS_DIR || DEPLOYMENT.credentialsDir;
  return dir ? path.resolve(REPO_ROOT, dir) : null;
}

export function credentialGroupFile(group: string): string {
  const name = (DEPLOYMENT.credentialFiles as Record<string, string | undefined>)[group] ?? `${group}.env`;
  return path.join(credentialsDir()!, name);
}

/** Reads a credential group file without caching (the admin shows what is on disk now). */
export function readCredentialFile(group: string): Record<string, string> {
  if (!credentialsDir()) return {};
  const file = credentialGroupFile(group);
  try {
    return existsSync(file) ? (parseEnv(readFileSync(file, "utf8")) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function credentialFileValue(group: string, key: string): string | null {
  const value = readCredentialFile(group)[key];
  return value !== undefined && value !== "" ? value : null;
}

export function parseEnvFile(file: string): Record<string, string> {
  try {
    return existsSync(file) ? (parseEnv(readFileSync(file, "utf8")) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function quoteEnvValue(value: string): string {
  return /^[^\s#"'`\\]*$/.test(value) ? value : JSON.stringify(value);
}

/** Applies key changes (null clears) to dotenv text, keeping comments and untouched lines. */
export function updateEnvFileText(text: string, updates: Record<string, string | null>): string {
  const lines = text === "" ? [] : text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  for (const [key, value] of Object.entries(updates)) {
    const idx = lines.findIndex((line) => new RegExp(`^\\s*${key}\\s*=`).test(line));
    const rendered = `${key}=${value === null ? "" : quoteEnvValue(value)}`;
    if (idx >= 0) {
      if (value === null && new RegExp(`^\\s*${key}\\s*=\\s*$`).test(lines[idx]!)) continue;
      lines[idx] = rendered;
    } else if (value !== null) {
      lines.push(rendered);
    }
  }
  return lines.join("\n") + (lines.length ? "\n" : "");
}

/** The file a restart-class key is written to. */
export function envFileTarget(item: EnvItem): string {
  if (item.credentialGroup && credentialsDir()) return credentialGroupFile(item.credentialGroup);
  return path.join(REPO_ROOT, ".env");
}

/** Writes dotenv content atomically (0600) after keeping the previous file as <file>.bak. */
export function writeEnvFileAtomic(file: string, text: string): { existed: boolean; previous: string } {
  const previous = existsSync(file) ? readFileSync(file, "utf8") : "";
  const existed = existsSync(file);
  mkdirSync(path.dirname(file), { recursive: true });
  if (existed && previous !== text) writeFileSync(`${file}.bak`, previous, { mode: 0o600 });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
  return { existed, previous };
}

// ---------- secret encryption (AES-256-GCM, key derived from ADMIN_CONFIG_SECRET) ----------

const MASTER_KEY_ENV = "ADMIN_CONFIG_SECRET";

function masterSecretRaw(): string | null {
  const fromEnv = process.env[MASTER_KEY_ENV];
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  return credentialFileValue("auth", MASTER_KEY_ENV);
}

export function masterKeyStatus(): { configured: boolean; valid: boolean; error?: string } {
  const raw = masterSecretRaw();
  if (!raw) return { configured: false, valid: false, error: "未配置 ADMIN_CONFIG_SECRET（16 位十六进制随机码），密钥类参数无法加密保存" };
  if (!/^[0-9a-fA-F]{16}$/.test(raw)) return { configured: true, valid: false, error: "ADMIN_CONFIG_SECRET 必须是 16 位十六进制随机码" };
  return { configured: true, valid: true };
}

function masterKey(): Buffer {
  const status = masterKeyStatus();
  if (!status.valid) throw new Error(status.error);
  const raw = masterSecretRaw()!;
  return Buffer.from(hkdfSync("sha256", Buffer.from(raw, "utf8"), Buffer.from("admin-console-config-salt-v1", "utf8"), Buffer.from("env-secret-encryption", "utf8"), 32));
}

export function encryptSecret(plain: string): string {
  const key = masterKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString("base64url")}.${tag.toString("base64url")}.${ciphertext.toString("base64url")}`;
}

export function decryptSecret(stored: string): string {
  const parts = stored.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("密钥密文格式不正确");
  const key = masterKey();
  const iv = Buffer.from(parts[1]!, "base64url");
  const tag = Buffer.from(parts[2]!, "base64url");
  const ciphertext = Buffer.from(parts[3]!, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
