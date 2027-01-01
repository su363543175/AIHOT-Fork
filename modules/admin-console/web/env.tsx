// Environment configuration page: grouped view of the editable whitelist, runtime (database-backed,
// effective on save) vs restart-class (written to the mounted config file) behaviour, process load
// state, pending diff summary, history and rollback. Secret values are never returned by the API.
import { useEffect, useMemo, useState } from "react";
import { data as routeData, useLoaderData, useRevalidator } from "react-router";
import { adminPageGet, GRAY_HEADERS } from "../../../apps/web/app/lib/admin.server.ts";
import { pageMeta } from "../../../apps/web/app/lib/seo.ts";
import type { EnvChange, EnvHistoryRow, EnvItem, EnvSaveResult, EnvView } from "../shared/contracts.ts";
import { AdminApiError, apiWrite } from "./api.ts";
import {
  AdminErrorBoundary, Button, Card, Field, fmtTime, Input, LogoutButton, Notice, PageHeader, Pill, Select, Switch, Textarea,
} from "./ui.tsx";

export function meta() {
  return pageMeta({ locale: "zh", title: "环境配置", path: "/admin/settings/env", noindex: true, nofollow: true });
}

export const headers = () => ({ ...GRAY_HEADERS, "X-Robots-Tag": "noindex, nofollow" });

export function ErrorBoundary() {
  return <AdminErrorBoundary />;
}

interface EnvLoaderData {
  view: EnvView;
  history: EnvHistoryRow[];
}

export async function loader({ request }: { request: Request }) {
  const [view, history] = await Promise.all([
    adminPageGet<EnvView>(request, "/api/modules/admin-console/settings/env"),
    adminPageGet<{ rows: EnvHistoryRow[] }>(request, "/api/modules/admin-console/settings/env/history?limit=50"),
  ]);
  return routeData({ view, history: history.rows } satisfies EnvLoaderData, { headers: GRAY_HEADERS });
}

const SOURCE_LABEL: Record<EnvItem["source"], string> = {
  database: "数据库",
  file: "配置文件",
  env: "环境变量",
  credentials: "凭据文件",
  default: "默认值",
  unset: "未设置",
};

const CHANGE_LABEL: Record<string, string> = {
  set: "设置",
  clear: "清除",
  modified: "修改",
  none: "无变化",
};

interface PendingChange {
  item: EnvItem;
  groupLabel: string;
  change: { value?: string; clear?: boolean };
  action: "set" | "modify" | "clear";
}

interface SaveResult {
  flags: EnvSaveResult;
  kind: "save" | "clear" | "rollback";
}

function omit<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function optionsOf(item: EnvItem): string[] {
  if (item.options?.length) return item.options;
  if (item.type === "boolean") return ["true", "false"];
  return [];
}

function constraintText(item: EnvItem): string | undefined {
  if (item.secret) return undefined;
  switch (item.type) {
    case "boolean": return "只接受 true 或 false";
    case "int": return item.min !== undefined || item.max !== undefined ? `整数${item.min !== undefined ? `，≥ ${item.min}` : ""}${item.max !== undefined ? `，≤ ${item.max}` : ""}` : "整数";
    case "number": return item.min !== undefined || item.max !== undefined ? `数字${item.min !== undefined ? `，≥ ${item.min}` : ""}${item.max !== undefined ? `，≤ ${item.max}` : ""}` : "数字";
    case "url": return "http(s) 地址，不能带用户名密码";
    case "urls": return "逗号分隔的 http(s) 地址";
    case "json": return "JSON 对象";
    case "hex32": return "32 位十六进制";
    case "hosts": return "逗号分隔的主机名";
    default: return undefined;
  }
}

function itemStatus(item: EnvItem, view: EnvView): { label: string; tone: "ok" | "warn" | "neutral" } {
  if (item.cls === "runtime") {
    if (!item.configured) return { label: "未设置", tone: "neutral" };
    const online = view.processes.filter((process) => process.online);
    if (online.length === 0) return { label: "已保存（进程均离线）", tone: "warn" };
    const behind = online.some((process) => process.loadedVersion < view.version);
    return behind ? { label: "等待生效", tone: "warn" } : { label: "已生效", tone: "ok" };
  }
  if (!item.configured) return { label: "未设置", tone: "neutral" };
  const allLoaded = item.loaded.length > 0 && item.loaded.every((entry) => !entry.online || entry.loaded);
  return allLoaded ? { label: "已生效", tone: "ok" } : { label: "需重启", tone: "warn" };
}

function ResultNotice({ result }: { result: SaveResult }) {
  const { flags, kind } = result;
  const title = kind === "rollback" ? "已回滚" : kind === "clear" ? "已清除" : "已保存";
  const parts: string[] = [];
  if (flags.runtimeChanged > 0) parts.push(`运行期参数 ${flags.runtimeChanged} 项已生效（下一请求起，版本 ${flags.version}）。`);
  if (flags.restartChanged > 0 || flags.needsRestart) {
    parts.push(`重启类参数 ${flags.restartChanged} 项已写入配置文件，需要重启 API 和 worker 后才生效（Docker：docker compose up -d --force-recreate api worker）。`);
  }
  if (flags.runtimeChanged > 0 && !flags.snapshotApplied) {
    parts.push("运行期配置快照刷新失败：请检查数据库与 ADMIN_CONFIG_SECRET；进程会继续使用上一次成功加载的配置，页面稍后刷新可查看状态。");
  }
  if (flags.runtimeChanged === 0 && flags.restartChanged === 0) parts.push("没有产生实际改动。");
  const tone: "ok" | "warn" | "info" = flags.restartChanged > 0 || flags.needsRestart ? "warn" : flags.runtimeChanged > 0 && flags.snapshotApplied ? "ok" : flags.runtimeChanged > 0 ? "warn" : "info";
  return <Notice tone={tone}>{title}：{parts.join(" ")}</Notice>;
}

export default function EnvPage() {
  const loaded = useLoaderData() as EnvLoaderData;
  const { view, history } = loaded;
  const revalidator = useRevalidator();

  const [group, setGroup] = useState(() => view.groups[0]?.id ?? "site");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [secretInputs, setSecretInputs] = useState<Record<string, string>>({});
  const [version, setVersion] = useState(view.version);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; conflict: boolean } | null>(null);
  const [result, setResult] = useState<SaveResult | null>(null);

  // Keep the page state aligned with a fresh loader (e.g. after another tab saved) unless the user
  // has pending edits, which stay on screen until an explicit refresh or a conflict is resolved.
  const pending = useMemo<PendingChange[]>(() => {
    const list: PendingChange[] = [];
    for (const entry of view.groups) {
      for (const item of entry.items) {
        if (item.secret) {
          const value = secretInputs[item.key] ?? "";
          if (value === "") continue;
          list.push({
            item,
            groupLabel: entry.label,
            change: { value },
            action: item.configured ? "modify" : "set",
          });
          continue;
        }
        const value = drafts[item.key];
        const initial = item.value ?? "";
        if (value === undefined || value === initial) continue;
        if (value === "") list.push({ item, groupLabel: entry.label, change: { value: "" }, action: "clear" });
        else list.push({ item, groupLabel: entry.label, change: { value }, action: initial === "" ? "set" : "modify" });
      }
    }
    return list;
  }, [view.groups, drafts, secretInputs]);

  const pendingGroups = useMemo(() => new Set(pending.map((entry) => entry.item.group)), [pending]);
  const activeGroup = view.groups.find((entry) => entry.id === group) ?? view.groups[0];
  const behind = view.processes.some((process) => process.online && process.loadedVersion < view.version);

  useEffect(() => {
    if (!behind) return;
    const timer = setInterval(() => {
      if (revalidator.state === "idle") void revalidator.revalidate();
    }, 3000);
    return () => clearInterval(timer);
  }, [behind, revalidator]);

  function setDraftValue(item: EnvItem, value: string) {
    const initial = item.value ?? "";
    setDrafts((current) => {
      if (value === initial) return omit(current, item.key);
      return { ...current, [item.key]: value };
    });
  }

  function showError(caught: unknown) {
    if (caught instanceof AdminApiError) {
      setError({ message: caught.message, conflict: caught.status === 409 });
      return;
    }
    setError({ message: caught instanceof Error ? caught.message : "请求失败，请稍后再试；已填内容不会丢失", conflict: false });
  }

  async function saveAll() {
    if (pending.length === 0) {
      setError({ message: "没有要保存的改动", conflict: false });
      return;
    }
    setBusy("save");
    setError(null);
    setResult(null);
    try {
      const changes: Record<string, { value?: string; clear?: boolean }> = {};
      for (const entry of pending) changes[entry.item.key] = entry.change;
      const flags = await apiWrite<EnvSaveResult>("PUT", "/settings/env", {
        version,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        changes,
      });
      setDrafts({});
      setSecretInputs({});
      setVersion(flags.version);
      setReason("");
      setResult({ flags, kind: "save" });
      void revalidator.revalidate();
    } catch (caught) {
      showError(caught);
    } finally {
      setBusy(null);
    }
  }

  async function clearSecret(item: EnvItem) {
    if (busy) return;
    setBusy(`clear:${item.key}`);
    setError(null);
    setResult(null);
    try {
      const flags = await apiWrite<EnvSaveResult>("PUT", "/settings/env", {
        version,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        changes: { [item.key]: { clear: true } },
      });
      setSecretInputs((current) => omit(current, item.key));
      setVersion(flags.version);
      setResult({ flags, kind: "clear" });
      void revalidator.revalidate();
    } catch (caught) {
      showError(caught);
    } finally {
      setBusy(null);
    }
  }

  async function rollback(row: EnvHistoryRow) {
    if (busy) return;
    setBusy(`rollback:${row.id}`);
    setError(null);
    setResult(null);
    try {
      const flags = await apiWrite<EnvSaveResult>("POST", "/settings/env/rollback", {
        version,
        historyId: row.id,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      });
      setDrafts({});
      setSecretInputs({});
      setVersion(flags.version);
      setResult({ flags, kind: "rollback" });
      void revalidator.revalidate();
    } catch (caught) {
      showError(caught);
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader
        title="环境配置"
        description="运行期参数保存到数据库后立即生效（约 2 秒内 API 与 worker 都会加载）；重启类参数写入挂载的配置文件，需重启 API 和 worker。密钥只显示是否已配置，不回显、不写入页面和审计。"
        actions={<LogoutButton />}
      />

      {!view.masterKey.valid && (
        <div className="mb-4">
          <Notice tone={view.masterKey.configured ? "error" : "warn"}>
            主密钥 <code className="mono">ADMIN_CONFIG_SECRET</code> {view.masterKey.configured ? "无效" : "尚未配置"}：{view.masterKey.error ?? "无法加密或解密密钥类运行期参数。"}
            请在 .env 或凭据文件中设置 16 位随机码（可运行 <code className="mono">node scripts/init-env.ts</code> 生成）后重启 API 和 worker；在此之前不能保存或回滚密钥类运行期参数，非密钥参数不受影响。
          </Notice>
        </div>
      )}

      {error && (
        <div className="mb-4">
          <Notice
            tone="error"
            action={error.conflict ? <Button size="sm" onClick={() => window.location.reload()}>刷新最新配置</Button> : undefined}
          >
            {error.message}
            {error.conflict && <span className="mt-1 block text-ui-caption-lg">你的输入还保留在页面上；可先复制待保存的值，再点“刷新最新配置”载入最新版本后重新保存。</span>}
          </Notice>
        </div>
      )}

      {result && (
        <div className="mb-4">
          <ResultNotice result={result} />
        </div>
      )}

      <Card
        title="进程加载状态"
        description={`当前配置版本 ${view.version}。运行期参数保存后 API 与 worker 会在约 2 秒内刷新；重启类参数需要重启对应进程。`}
        className="mb-4"
      >
        {view.processes.length === 0 ? (
          <p className="text-ui-label text-ink-3">还没有进程心跳。启动 API 和 worker 后会在这里显示它们加载的配置版本。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-left text-ui-label">
              <thead className="text-ui-caption-lg text-ink-3">
                <tr>
                  <th className="px-2 py-1.5 font-medium">进程</th>
                  <th className="px-2 py-1.5 font-medium">状态</th>
                  <th className="px-2 py-1.5 font-medium">PID</th>
                  <th className="px-2 py-1.5 font-medium">启动时间</th>
                  <th className="px-2 py-1.5 font-medium">最近心跳</th>
                  <th className="px-2 py-1.5 font-medium">已加载版本</th>
                  <th className="px-2 py-1.5 font-medium">说明</th>
                </tr>
              </thead>
              <tbody>
                {view.processes.map((process) => {
                  const lagging = process.online && process.loadedVersion < view.version;
                  return (
                    <tr key={process.name} className="border-t border-line">
                      <td className="px-2 py-2 font-medium text-ink">{process.name}</td>
                      <td className="px-2 py-2"><Pill tone={process.online ? "ok" : "neutral"}>{process.online ? "在线" : "离线"}</Pill></td>
                      <td className="num px-2 py-2">{process.pid}</td>
                      <td className="whitespace-nowrap px-2 py-2 text-ink-3">{fmtTime(process.startedAt)}</td>
                      <td className="whitespace-nowrap px-2 py-2 text-ink-3">{fmtTime(process.heartbeatAt)}</td>
                      <td className="num px-2 py-2">{process.loadedVersion}</td>
                      <td className="px-2 py-2">
                        {!process.online ? <span className="text-ink-4">离线</span> : lagging ? <Pill tone="warn">落后，等待刷新</Pill> : <Pill tone="ok">已加载最新</Pill>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="mb-4 flex flex-wrap gap-1.5">
        {view.groups.map((entry) => (
          <button
            key={entry.id}
            type="button"
            aria-pressed={activeGroup?.id === entry.id}
            onClick={() => setGroup(entry.id)}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-ui-label press lg:min-h-9 ${activeGroup?.id === entry.id ? "bg-ink font-medium text-bg" : "border border-line-strong bg-surface text-ink-3 hover:text-ink"}`}
          >
            {entry.label}
            {pendingGroups.has(entry.id) && <span aria-label="有未保存改动" className="inline-block size-1.5 rounded-full bg-hot" />}
          </button>
        ))}
      </div>

      {activeGroup && (
        <Card className="mb-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-ui-body font-semibold text-ink">{activeGroup.label}</h2>
              <p className="mt-0.5 text-ui-caption-lg text-ink-4">
                {activeGroup.items.some((item) => item.cls === "restart")
                  ? "本组包含重启类参数，保存后请重启 API 和 worker。"
                  : "本组参数保存在数据库，保存后下一请求起生效。"}
              </p>
            </div>
            <span className="text-ui-caption-lg text-ink-4">共 {activeGroup.items.length} 项</span>
          </div>
          <div>
            {activeGroup.items.map((item) => {
              const initial = item.value ?? "";
              const currentValue = drafts[item.key] ?? initial;
              const status = itemStatus(item, view);
              const options = optionsOf(item);
              const constraints = constraintText(item);
              const secretValue = secretInputs[item.key] ?? "";
              return (
                <div key={item.key} className="border-t border-line py-4 first:border-t-0 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="mono text-ui-body-sm font-semibold text-ink">{item.key}</code>
                    <Pill tone={item.cls === "runtime" ? "accent" : "neutral"}>{item.cls === "runtime" ? "运行期" : "需重启"}</Pill>
                    {item.secret && <Pill tone="warn">密钥</Pill>}
                    <Pill tone={status.tone}>{status.label}</Pill>
                    <Pill tone="neutral">{item.secret ? (item.configured ? "已配置" : "未配置") : SOURCE_LABEL[item.source]}</Pill>
                  </div>
                  <div className="mt-1 text-ui-label leading-relaxed text-ink-2">{item.label}</div>

                  <div className="mt-2">
                    {item.secret ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          type="password"
                          autoComplete="new-password"
                          value={secretValue}
                          onChange={(event) => setSecretInputs((current) => ({ ...current, [item.key]: event.target.value }))}
                          placeholder={item.configured ? "已配置（不回显），留空表示不修改" : "未配置，输入新值"}
                          className="max-w-md"
                          spellCheck={false}
                        />
                        {item.configured && (
                          <Button size="sm" onClick={() => clearSecret(item)} busy={busy === `clear:${item.key}`} disabled={busy !== null}>
                            清除
                          </Button>
                        )}
                      </div>
                    ) : item.type === "boolean" ? (
                      <Switch
                        checked={currentValue === "true"}
                        onChange={(next) => setDraftValue(item, next ? "true" : "false")}
                        label={item.label}
                      />
                    ) : (item.type === "enum" || item.type === "model") && options.length > 0 ? (
                      <Select
                        className="max-w-md"
                        value={currentValue}
                        onChange={(event) => setDraftValue(item, event.target.value)}
                        disabled={busy !== null}
                      >
                        {item.type === "model" && <option value="">（按默认）</option>}
                        {currentValue !== "" && !options.includes(currentValue) && <option value={currentValue}>{currentValue}（当前值）</option>}
                        {options.map((option) => <option key={option} value={option}>{option}</option>)}
                      </Select>
                    ) : item.type === "json" ? (
                      <Textarea
                        rows={3}
                        value={currentValue}
                        onChange={(event) => setDraftValue(item, event.target.value)}
                        placeholder={item.default !== undefined ? `默认：${item.default}` : "JSON，例如 {\"key\":\"value\"}"}
                        disabled={busy !== null}
                        spellCheck={false}
                      />
                    ) : (
                      <Input
                        value={currentValue}
                        onChange={(event) => setDraftValue(item, event.target.value)}
                        placeholder={item.default !== undefined ? `默认：${item.default}` : "未设置"}
                        inputMode={item.type === "int" || item.type === "number" ? "numeric" : undefined}
                        spellCheck={false}
                        disabled={busy !== null}
                        className="max-w-md"
                      />
                    )}
                  </div>

                  <div className="mt-1.5 space-y-1 text-ui-caption-lg leading-relaxed text-ink-4">
                    {constraints && <div>格式：{constraints}{item.options?.length && item.type !== "boolean" ? `（可选：${item.options.join(" / ")}）` : ""}</div>}
                    {item.default !== undefined && item.default !== "" && <div>默认值：{item.default}</div>}
                    {item.cls === "runtime" && item.dbSet && (item.updatedAt || item.updatedBy) && (
                      <div>数据库覆盖更新于 {fmtTime(item.updatedAt)}{item.updatedBy ? `（${item.updatedBy}）` : ""}</div>
                    )}
                    {item.cls === "restart" && (
                      <>
                        <div>
                          配置文件中的值：{item.secret
                            ? (item.source === "file" ? "已写入（不回显）" : item.source === "env" ? "来自环境变量" : SOURCE_LABEL[item.source])
                            : (item.fileValue === null || item.fileValue === "" ? "未写入" : item.fileValue)}
                        </div>
                        {item.loaded.map((entry) => (
                          <div key={entry.process}>
                            {entry.process} 进程：{!entry.online ? "离线" : entry.loaded ? "已加载最新值" : "未加载（需重启）"}
                            {!item.secret && entry.online && !entry.loaded && entry.value !== null ? `（当前加载值：${entry.value === "" ? "空" : entry.value}）` : ""}
                          </div>
                        ))}
                      </>
                    )}
                    {item.cls === "runtime" && (
                      <div>保存位置：数据库；来源优先级：数据库覆盖 → 环境变量 / 凭据文件 → 默认值。</div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      <Card
        title="待保存改动"
        description="保存前确认 diff 摘要；密钥只显示已配置/已修改/已清除，不回显值。保存带版本号校验，冲突时提示刷新并保留输入；理由选填。安全阀关闭与密钥清除不会被其他参数校验阻塞。"
        className="mb-4"
      >
        {pending.length === 0 ? (
          <p className="text-ui-label text-ink-3">当前没有未保存的改动。当前版本：{version}。</p>
        ) : (
          <>
            <ul className="space-y-1.5">
              {pending.map((entry) => {
                const item = entry.item;
                const before = item.secret
                  ? (item.configured ? "已配置" : "未设置")
                  : (item.value === null || item.value === undefined || item.value === "" ? "未设置" : truncate(item.value, 80));
                const after = item.secret
                  ? "已修改（不回显）"
                  : (entry.action === "clear" ? "已清除" : truncate(entry.change.value ?? "", 80));
                return (
                  <li key={item.key} className="flex flex-wrap items-center gap-1.5 text-ui-label text-ink-2">
                    <Pill tone="neutral">{entry.groupLabel}</Pill>
                    <code className="mono text-ui-caption-lg text-ink-2">{item.key}</code>
                    <Pill tone={item.cls === "runtime" ? "accent" : "neutral"}>{item.cls === "runtime" ? "保存即生效" : "需重启"}</Pill>
                    <Pill tone={item.secret ? "warn" : "neutral"}>{entry.action === "set" ? "设置" : entry.action === "modify" ? "修改" : "清除"}</Pill>
                    <span className="text-ink-4">{before} → {after}</span>
                  </li>
                );
              })}
            </ul>
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
              <Field label="修改理由" hint="选填，会写进审计记录；不填也可以保存。">
                <Input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} placeholder="例如：调整模型接口地址" />
              </Field>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="primary" onClick={saveAll} busy={busy === "save"} disabled={busy !== null}>
                  保存改动（{pending.length} 项）
                </Button>
                <Button
                  onClick={() => { setDrafts({}); setSecretInputs({}); setError(null); }}
                  disabled={busy !== null}
                >
                  放弃未保存改动
                </Button>
              </div>
            </div>
            {pending.some((entry) => entry.item.cls === "restart") && (
              <div className="mt-3">
                <Notice tone="warn">包含重启类参数：保存成功后需重启 API 和 worker 才会生效（Docker：docker compose up -d --force-recreate api worker）。页面会分别显示“已生效”和“需重启”。</Notice>
              </div>
            )}
          </>
        )}
      </Card>

      <Card
        title={`修改记录（最近 ${history.length} 条）`}
        description="回滚会按运行期/重启类分别立即生效或提示重启，并新增一条历史版本和审计记录；不弹二次确认，密钥脱敏显示。"
      >
        {history.length === 0 ? (
          <p className="text-ui-label text-ink-3">还没有配置修改记录。</p>
        ) : (
          <div>
            {history.map((row) => (
              <div key={row.id} className="border-t border-line py-3 first:border-t-0 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-ui-label">
                      <span className="mono text-ui-caption-lg text-ink-4">#{row.id}</span>
                      <span className="text-ink-3">{fmtTime(row.createdAt)}</span>
                      <span className="font-medium text-ink">{row.actor}</span>
                      <Pill tone={row.action === "rollback" ? "warn" : "neutral"}>{row.action === "rollback" ? `回滚${row.targetId ? `（自 #${row.targetId}）` : ""}` : "修改"}</Pill>
                      {row.reason && <span className="text-ink-3">理由：{row.reason}</span>}
                    </div>
                    <ul className="mt-1.5 space-y-1 text-ui-label text-ink-3">
                      {(row.changes ?? []).map((change: EnvChange) => (
                        <li key={change.key} className="flex flex-wrap items-center gap-1.5">
                          <code className="mono text-ui-caption-lg text-ink-2">{change.key}</code>
                          <Pill tone={change.cls === "runtime" ? "accent" : "neutral"}>{change.cls === "runtime" ? "运行期" : "重启"}</Pill>
                          <span>{CHANGE_LABEL[change.change] ?? change.change}</span>
                          {change.secret ? (
                            <span className="text-ink-4">（密钥已脱敏）</span>
                          ) : (
                            <span className="break-all text-ink-4">
                              {change.before === null || change.before === undefined || change.before === "" ? "未设置" : truncate(String(change.before), 80)}
                              {" → "}
                              {change.after === null || change.after === undefined || change.after === "" ? "已清除" : truncate(String(change.after), 80)}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => rollback(row)}
                    busy={busy === `rollback:${row.id}`}
                    disabled={busy !== null}
                  >
                    回滚到修改前
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </>
  );
}
