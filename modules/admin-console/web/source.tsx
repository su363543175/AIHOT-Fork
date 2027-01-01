// New / edit source page: sends the editable fields through updateSource/createSource, previews the
// current draft without writing anything, shows runs/items/audit history, and hides secret values
// (config placeholders are masked by the backend and restored there when left untouched).
import { useMemo, useState } from "react";
import { data as routeData, useLoaderData, useRevalidator } from "react-router";
import { adminPageGet, GRAY_HEADERS } from "../../../apps/web/app/lib/admin.server.ts";
import { Link, useNavigate } from "../../../apps/web/app/lib/link.tsx";
import { pageMeta } from "../../../apps/web/app/lib/seo.ts";
import type { AdminSource, FetchResult, SourceDetail, SourceMeta, SourcePreview } from "../shared/contracts.ts";
import { KIND_LABEL, SOURCE_KIND_HINTS } from "../shared/source-hints.ts";
import { AdminApiError, apiModuleWrite, apiRead, apiWrite } from "./api.ts";
import {
  AdminErrorBoundary, Button, Card, Field, fmtTime, Input, LogoutButton, Notice, PageHeader, Pill, Select, Switch, Textarea,
} from "./ui.tsx";

export function meta() {
  return pageMeta({ locale: "zh", title: "信源管理", path: "/admin/sources", noindex: true, nofollow: true });
}

export const headers = () => ({ ...GRAY_HEADERS, "X-Robots-Tag": "noindex, nofollow" });

export function ErrorBoundary() {
  return <AdminErrorBoundary />;
}

type LoaderData =
  | { mode: "new"; meta: SourceMeta }
  | { mode: "edit"; meta: SourceMeta; detail: SourceDetail };

export async function loader({ request, params }: { request: Request; params: { id?: string } }) {
  const meta = await adminPageGet<SourceMeta>(request, "/api/modules/admin-console/sources/meta");
  if (params.id === "new") return routeData({ mode: "new" as const, meta }, { headers: GRAY_HEADERS });
  const detail = await adminPageGet<SourceDetail>(request, `/api/modules/admin-console/sources/${encodeURIComponent(params.id ?? "")}`);
  return routeData({ mode: "edit" as const, meta, detail }, { headers: GRAY_HEADERS });
}

interface Draft {
  id: string;
  name: string;
  kind: string;
  config: Record<string, unknown>;
  configText: string;
  tier: string;
  selection_class: string;
  participation_mode: string;
  owner_entity_id: string;
  signal_group_id: string;
  interval_minutes: string;
  tagsText: string;
  uses: string[];
  site_fulltext: boolean;
  syndicate_fulltext: boolean;
  enabled: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function draftFromSource(source: AdminSource): Draft {
  const config = isPlainObject(source.config) ? source.config : {};
  return {
    id: source.id,
    name: source.name,
    kind: source.kind,
    config,
    configText: JSON.stringify(config, null, 2),
    tier: source.tier,
    selection_class: source.selection_class ?? "",
    participation_mode: source.participation_mode,
    owner_entity_id: source.owner_entity_id ?? "",
    signal_group_id: source.signal_group_id ?? "",
    interval_minutes: String(source.interval_minutes),
    tagsText: (source.tags ?? []).join(", "),
    uses: [...(source.uses ?? [])],
    site_fulltext: source.site_fulltext,
    syndicate_fulltext: source.syndicate_fulltext,
    enabled: source.enabled,
  };
}

function newDraft(meta: SourceMeta): Draft {
  return {
    id: "",
    name: "",
    kind: meta.kinds[0]?.value ?? "rss",
    config: {},
    configText: "{}",
    tier: "T2",
    selection_class: "",
    participation_mode: "editorial",
    owner_entity_id: "",
    signal_group_id: "",
    interval_minutes: "",
    tagsText: "",
    uses: [],
    site_fulltext: meta.defaults.siteFulltext,
    syndicate_fulltext: false,
    enabled: true,
  };
}

function fieldText(value: unknown): string {
  if (typeof value === "string") return value;
  return JSON.stringify(value ?? null);
}

function formTextsFrom(config: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(config)) out[key] = fieldText(value);
  return out;
}

type ParsedField = { ok: true; value: unknown } | { ok: false; error: string };

function parseConfigField(text: string): ParsedField {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: "" };
  if (/^[{["]/.test(trimmed) || /^(?:true|false|null|-?\d)/.test(trimmed)) {
    try {
      return { ok: true, value: JSON.parse(trimmed) as unknown };
    } catch {
      if (/^[{["]/.test(trimmed)) return { ok: false, error: "不是有效的 JSON" };
    }
  }
  return { ok: true, value: text };
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const PREVIEW_KINDS = ["rss", "web_list", "json_list", "x_search"];
const TIER_LABEL: Record<string, string> = {
  T1: "T1 官方一手",
  T1_5: "T1_5 官方账号与准官方创作者",
  T2: "T2 媒体与个人",
  EXCLUDE_MP: "EXCLUDE_MP 不参与精选",
};

interface Feedback {
  tone: "ok" | "info" | "warn" | "error";
  message: string;
  conflict?: boolean;
  duplicate?: { id: string; name: string };
}

function republishLabel(republish: Record<string, unknown>): { tone: "info" | "ok" | "warn" | "error"; text: string } {
  const status = String(republish.status ?? "");
  if (status === "queued") return { tone: "info", text: "重新发布已排队，等待 worker 处理" };
  if (status === "running") {
    const progress = typeof republish.done === "number" && typeof republish.total === "number"
      ? `（${republish.done}/${republish.total}）`
      : "";
    return { tone: "info", text: `正在重新发布${progress}` };
  }
  if (status === "done") return { tone: "ok", text: "已重新发布，公开结果已按新设置更新" };
  if (status === "failed") return { tone: "error", text: `重新发布失败：${String(republish.error ?? "未知原因")}` };
  return { tone: "info", text: `重新发布状态：${JSON.stringify(republish)}` };
}

export default function SourcePage() {
  const loaded = useLoaderData() as LoaderData;
  const { meta } = loaded;
  const isNew = loaded.mode === "new";
  const detail = loaded.mode === "edit" ? loaded.detail : null;
  const revalidator = useRevalidator();
  const navigate = useNavigate();

  const initialDraft = useMemo<Draft>(() => loaded.mode === "edit" ? draftFromSource(loaded.detail.source) : newDraft(loaded.meta), [loaded]);
  const [draft, setDraft] = useState<Draft>(() => initialDraft);
  const [formTexts, setFormTexts] = useState<Record<string, string>>(() => formTextsFrom(initialDraft.config));
  const [version, setVersion] = useState(() => loaded.mode === "edit" ? loaded.detail.source.updated_at : "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<null | "save" | "toggle" | "fetch" | "preview" | "reload" | "resolve">(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [editor, setEditor] = useState<"form" | "json">("form");
  const [configError, setConfigError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<SourcePreview | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [wxLink, setWxLink] = useState("");
  const [wxNote, setWxNote] = useState<{ tone: "ok" | "warn" | "error"; text: string } | null>(null);

  const kindInfo = useMemo(() => meta.kinds.find((kind) => kind.value === draft.kind), [meta.kinds, draft.kind]);
  const configKeys = kindInfo?.configKeys ?? [];
  const hint = SOURCE_KIND_HINTS[draft.kind];
  const kindChoices = isNew ? meta.kinds.map((kind) => kind.value) : meta.replaceableKinds;
  const kindLocked = !isNew && !meta.replaceableKinds.includes(draft.kind);
  const replaceable = meta.replaceableKinds.includes(draft.kind);
  const canPreview = PREVIEW_KINDS.includes(draft.kind);
  const extraKeys = Object.keys(draft.config).filter((key) => !configKeys.includes(key));

  function applyConfig(next: Record<string, unknown>) {
    setDraft((current) => ({ ...current, config: next, configText: JSON.stringify(next, null, 2) }));
    setFormTexts(formTextsFrom(next));
    setFieldErrors({});
    setConfigError("");
  }

  function switchEditor(next: "form" | "json") {
    if (next === editor) return;
    if (next === "form") {
      if (configError) {
        setFeedback({ tone: "error", message: `采集配置不是有效的 JSON：${configError}` });
        return;
      }
      applyConfig(draft.config);
    } else {
      setDraft((current) => ({ ...current, configText: JSON.stringify(current.config, null, 2) }));
      setConfigError("");
    }
    setEditor(next);
  }

  function onJsonChange(text: string) {
    let parsed: Record<string, unknown> | null = null;
    try {
      const json = JSON.parse(text) as unknown;
      if (!isPlainObject(json)) throw new Error("采集配置必须是 JSON 对象，例如 {\"feedUrl\": \"https://...\"}");
      parsed = json;
      setConfigError("");
      setFormTexts(formTextsFrom(json));
    } catch (error) {
      setConfigError(error instanceof Error ? error.message : "JSON 格式不正确");
    }
    setDraft((current) => ({ ...current, configText: text, ...(parsed ? { config: parsed } : {}) }));
  }

  function onFormField(key: string, text: string) {
    setFormTexts((current) => ({ ...current, [key]: text }));
    const parsed = parseConfigField(text);
    if (!parsed.ok) {
      setFieldErrors((current) => ({ ...current, [key]: parsed.error }));
      return;
    }
    setFieldErrors((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    setDraft((current) => {
      const next = { ...current.config };
      if (text === "") delete next[key];
      else next[key] = parsed.value;
      return { ...current, config: next, configText: JSON.stringify(next, null, 2) };
    });
  }

  function onKindChange(kind: string) {
    setDraft((current) => ({ ...current, kind }));
    setFieldErrors({});
  }

  function setLocalDraft(patch: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...patch }));
  }

  function toggleUse(key: string) {
    setDraft((current) => ({
      ...current,
      uses: current.uses.includes(key) ? current.uses.filter((use) => use !== key) : [...current.uses, key],
    }));
  }

  function editablePayload(includeEnabled: boolean) {
    const interval = draft.interval_minutes.trim();
    return {
      name: draft.name.trim(),
      kind: draft.kind,
      ...(includeEnabled ? { enabled: draft.enabled, signal_group_id: draft.signal_group_id.trim() || null } : {}),
      ...(interval ? { interval_minutes: Number(interval) } : {}),
      tier: draft.tier,
      selection_class: draft.selection_class || null,
      participation_mode: draft.participation_mode,
      owner_entity_id: draft.owner_entity_id.trim() || null,
      site_fulltext: draft.site_fulltext,
      syndicate_fulltext: draft.syndicate_fulltext,
      tags: draft.tagsText.split(",").map((tag) => tag.trim()).filter(Boolean),
      uses: draft.uses,
      config: draft.config,
    };
  }

  function validateLocal(): string | null {
    if (isNew && !/^[a-z0-9][a-z0-9-]{2,79}$/.test(draft.id.trim())) {
      return "信源 ID 需为 3–80 位小写字母、数字或连字符，且以字母或数字开头";
    }
    if (!draft.name.trim()) return "请填写信源名称";
    if (configError) return `采集配置不是有效的 JSON：${configError}`;
    if (Object.keys(fieldErrors).length > 0) return "采集配置里有字段格式不正确，请修正后再保存";
    if (isNew && draft.kind !== "external" && Object.keys(draft.config).length === 0) return "请填写采集配置（可以先点“载入示例”再改成实际地址）";
    const interval = draft.interval_minutes.trim();
    if (interval && (!/^\d+$/.test(interval) || Number(interval) < 1 || Number(interval) > 1440)) {
      return "抓取间隔需为 1–1440 的整数（分钟）";
    }
    if (draft.tagsText.split(",").map((tag) => tag.trim()).filter(Boolean).length > 30) return "标签最多 30 个";
    return null;
  }

  function showError(error: unknown) {
    if (error instanceof AdminApiError) {
      if (error.code === "duplicate_source") {
        const duplicate = (error.body as { duplicate?: { id: string; name: string } } | null)?.duplicate;
        setFeedback({ tone: "error", message: error.message, duplicate });
        return;
      }
      if (error.status === 409) {
        setFeedback({ tone: "error", message: error.message, conflict: true });
        return;
      }
      setFeedback({ tone: "error", message: error.message });
      return;
    }
    setFeedback({ tone: "error", message: error instanceof Error ? error.message : "请求失败，请稍后再试；已填内容不会丢失" });
  }

  function syncFromSource(source: AdminSource) {
    setDraft(draftFromSource(source));
    setFormTexts(formTextsFrom(isPlainObject(source.config) ? source.config : {}));
    setVersion(source.updated_at);
    setFieldErrors({});
    setConfigError("");
  }

  async function resolveWxLink() {
    const url = wxLink.trim();
    if (!url) {
      setWxNote({ tone: "warn", text: "请先粘贴公众号文章链接" });
      return;
    }
    setBusy("resolve");
    setWxNote(null);
    try {
      const result = await apiModuleWrite<{ ok: boolean; error?: string; biz?: string; bookId?: string; ghid?: string; nickname?: string; latestTitle?: string; warnings?: string[] }>(
        "/api/modules/wxfeed/resolve", { url });
      if (!result.ok) {
        setWxNote({ tone: "error", text: result.error ?? "解析失败" });
        return;
      }
      const next = { ...draft.config };
      if (result.biz) next.biz = result.biz;
      if (result.ghid) next.ghid = result.ghid;
      if (result.nickname) next.nickname = result.nickname;
      applyConfig(next);
      const patch: Partial<Draft> = {};
      if (!draft.name.trim() && result.nickname) patch.name = result.nickname;
      if (isNew && !draft.id.trim() && result.bookId) patch.id = `mp-${result.bookId.slice("MP_WXS_".length).slice(-8)}`;
      if (Object.keys(patch).length) setLocalDraft(patch);
      const title = result.latestTitle ? `，最新文章《${result.latestTitle}》` : "";
      const warn = result.warnings?.length ? `；${result.warnings.join("；")}` : "";
      setWxNote({ tone: warn ? "warn" : "ok", text: `已解析出公众号（biz 已填入采集配置${title}）${warn}` });
    } catch (error) {
      if (error instanceof AdminApiError) setWxNote({ tone: "error", text: error.message });
      else setWxNote({ tone: "error", text: error instanceof Error ? error.message : "解析请求失败" });
    } finally {
      setBusy(null);
    }
  }

  async function reloadLatest() {
    if (isNew) return;
    setBusy("reload");
    setFeedback(null);
    try {
      const latest = await apiRead<SourceDetail>(`/sources/${encodeURIComponent(draft.id)}`);
      syncFromSource(latest.source);
      setPreview(null);
      setReason("");
      setFeedback({ tone: "info", message: "已载入最新数据" });
      await revalidator.revalidate();
    } catch (error) {
      showError(error);
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    const problem = validateLocal();
    if (problem) {
      setFeedback({ tone: "error", message: problem });
      return;
    }
    setBusy("save");
    setFeedback(null);
    try {
      if (isNew) {
        const created = await apiWrite<{ source: AdminSource }>("POST", "/sources", { id: draft.id.trim(), ...editablePayload(false) });
        navigate(`/admin/sources/${encodeURIComponent(created.source.id)}`);
        return;
      }
      const updated = await apiWrite<{ source: AdminSource }>("PATCH", `/sources/${encodeURIComponent(draft.id)}`, {
        patch: editablePayload(true),
        version,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      });
      syncFromSource(updated.source);
      setReason("");
      setPreview(null);
      setFeedback({ tone: "ok", message: "已保存修改" });
      await revalidator.revalidate();
    } catch (error) {
      showError(error);
    } finally {
      setBusy(null);
    }
  }

  async function toggleEnabled() {
    if (isNew) return;
    setBusy("toggle");
    setFeedback(null);
    const next = !draft.enabled;
    try {
      const updated = await apiWrite<{ source: AdminSource }>("PATCH", `/sources/${encodeURIComponent(draft.id)}`, {
        patch: { enabled: next },
        version,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      });
      setVersion(updated.source.updated_at);
      setDraft((current) => ({ ...current, enabled: updated.source.enabled }));
      setFeedback({ tone: "ok", message: next ? "已恢复信源，等待下一次调度" : "已暂停信源，健康度显示为已暂停" });
      await revalidator.revalidate();
    } catch (error) {
      showError(error);
    } finally {
      setBusy(null);
    }
  }

  async function runFetch() {
    if (isNew) return;
    setBusy("fetch");
    setFeedback(null);
    try {
      const result = await apiWrite<FetchResult>("POST", `/sources/${encodeURIComponent(draft.id)}/fetch`);
      setFeedback({ tone: result.jobId ? "ok" : "info", message: result.note });
      await revalidator.revalidate();
    } catch (error) {
      showError(error);
    } finally {
      setBusy(null);
    }
  }

  async function runPreview() {
    if (configError) {
      setFeedback({ tone: "error", message: `采集配置不是有效的 JSON：${configError}` });
      return;
    }
    setBusy("preview");
    setFeedback(null);
    try {
      const id = isNew ? draft.id.trim() : draft.id;
      const result = await apiWrite<SourcePreview>("POST", "/sources/preview", {
        ...(id ? { id } : {}),
        kind: draft.kind,
        config: draft.config,
      });
      setPreview(result);
      setPreviewOpen(false);
      setFeedback({ tone: "ok", message: `预览完成：用时 ${result.ms} ms，共取到 ${result.count} 条（未写入文章库）` });
    } catch (error) {
      showError(error);
    } finally {
      setBusy(null);
    }
  }

  const republish = detail?.republish ? republishLabel(detail.republish) : null;
  const title = isNew ? "新增信源" : (detail?.source.name ?? draft.name);
  const description = isNew
    ? "填写基础信息与采集配置，建议先预览抓取确认能取到内容，再保存。"
    : `ID：${draft.id} · 类型：${KIND_LABEL[draft.kind] ?? draft.kind} · 最近更新：${fmtTime(detail?.source.updated_at)}`;
  const visiblePreviewItems = preview ? (previewOpen ? preview.items : preview.items.slice(0, 5)) : [];

  return (
    <>
      <div className="mb-2">
        <Link to="/admin/sources" className="text-ui-label text-ink-3 hover:text-ink">← 返回信源列表</Link>
      </div>
      <PageHeader
        title={title}
        description={description}
        actions={
          <>
            {!isNew && (
              <>
                <Button size="sm" onClick={toggleEnabled} busy={busy === "toggle"} disabled={busy !== null}>
                  {draft.enabled ? "暂停信源" : "恢复信源"}
                </Button>
                <Button size="sm" onClick={runFetch} busy={busy === "fetch"} disabled={busy !== null}>
                  立即抓取
                </Button>
              </>
            )}
            <LogoutButton />
          </>
        }
      />

      {feedback && (
        <div className="mb-4">
          <Notice
            tone={feedback.tone}
            action={
              <>
                {feedback.conflict && (
                  <Button size="sm" onClick={reloadLatest} busy={busy === "reload"}>刷新最新数据</Button>
                )}
                {feedback.duplicate && (
                  <Link to={`/admin/sources/${encodeURIComponent(feedback.duplicate.id)}`} className="inline-flex h-11 items-center rounded-full bg-accent px-4 text-ui-label-lg font-medium text-accent-contrast hover:bg-accent-ink lg:h-9 touch:h-11">
                    查看已有信源
                  </Link>
                )}
              </>
            }
          >
            {feedback.message}
          </Notice>
        </div>
      )}

      {republish && (
        <div className="mb-4">
          <Notice tone={republish.tone}>{republish.text}</Notice>
        </div>
      )}

      {isNew && (
        <div className="mb-4">
          <Notice tone="info">创建后会进入正常抓取调度（下次抓取立即生效），可以到详情页查看首次抓取结果。</Notice>
        </div>
      )}

      {detail && (
        <div className="mb-4 grid grid-cols-1 gap-3 lg:grid-cols-[280px_minmax(0,1fr)]">
          <div className="card grid grid-cols-3 gap-2 px-4 py-3">
            <div>
              <div className="text-ui-caption-lg text-ink-4">入库总数</div>
              <div className="num mt-1 text-ui-body font-semibold text-ink">{detail.stats.total}</div>
            </div>
            <div>
              <div className="text-ui-caption-lg text-ink-4">近 7 天</div>
              <div className="num mt-1 text-ui-body font-semibold text-ink">{detail.stats.last7d}</div>
            </div>
            <div>
              <div className="text-ui-caption-lg text-ink-4">已精选</div>
              <div className="num mt-1 text-ui-body font-semibold text-ink">{detail.stats.selected}</div>
            </div>
          </div>
          <div className="card flex flex-wrap items-center gap-x-5 gap-y-1.5 px-4 py-3 text-ui-label text-ink-3">
            <span className="flex items-center gap-1.5"><Pill tone={draft.enabled ? "ok" : "neutral"}>{draft.enabled ? "启用" : "暂停"}</Pill></span>
            <span>健康度：{detail.source.health}</span>
            <span>连续失败：{detail.source.fail_count}</span>
            <span>下次抓取：{fmtTime(detail.source.next_fetch_at)}</span>
            <span>最近成功：{fmtTime(detail.source.last_ok_at)}</span>
            <span>最近抓取：{fmtTime(detail.source.last_fetch_at)}</span>
            {detail.source.last_error && <span className="w-full text-hot">最近错误：{detail.source.last_error}</span>}
          </div>
        </div>
      )}

      <Card title="基础信息" className="mb-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field
            label="信源 ID"
            hint={isNew ? "3–80 位小写字母、数字或连字符，以字母或数字开头；创建后不能修改。" : "创建后不能修改。"}
          >
            {isNew ? (
              <Input value={draft.id} onChange={(event) => setLocalDraft({ id: event.target.value })} placeholder="例如 ai-news-rss" maxLength={80} />
            ) : (
              <div className="mono flex h-11 items-center rounded-control border border-line-soft bg-bg-sunk px-3 text-ui-body-sm text-ink-2 lg:h-10">{draft.id}</div>
            )}
          </Field>
          <Field label="名称">
            <Input value={draft.name} onChange={(event) => setLocalDraft({ name: event.target.value })} maxLength={200} placeholder="显示在后台和公开来源里的名称" />
          </Field>
          <Field
            label="类型"
            hint={isNew
              ? "采集配置按类型校验；外部推送和微信公众号由外部写入。"
              : replaceable
                ? "仅 RSS、网页列表、JSON 列表之间可调整采集方式；调整须提供完整配置，且不能扩大既有 publishedAfter 范围。"
                : "这个类型不支持在这里调整采集方式。"}
          >
            <Select value={draft.kind} disabled={kindLocked} onChange={(event) => onKindChange(event.target.value)}>
              {kindChoices.map((kind) => (
                <option key={kind} value={kind}>{KIND_LABEL[kind] ? `${KIND_LABEL[kind]}（${kind}）` : kind}</option>
              ))}
              {!kindChoices.includes(draft.kind) && <option value={draft.kind}>{KIND_LABEL[draft.kind] ?? draft.kind}</option>}
            </Select>
          </Field>
          <Field label="分级 tier">
            <Select value={draft.tier} onChange={(event) => setLocalDraft({ tier: event.target.value })}>
              {meta.tiers.map((tier) => <option key={tier} value={tier}>{TIER_LABEL[tier] ?? tier}</option>)}
            </Select>
          </Field>
          <Field label="类别 selection_class" hint="行业包里的信源类别，用于提高入选门槛；可留空。">
            <Select value={draft.selection_class} onChange={(event) => setLocalDraft({ selection_class: event.target.value })}>
              <option value="">无</option>
              {meta.selectionClasses.map((item) => (
                <option key={item.key} value={item.key}>{item.label}（阈值 ≥ {item.threshold}）</option>
              ))}
            </Select>
          </Field>
          <Field label="参与模式">
            <Select value={draft.participation_mode} onChange={(event) => setLocalDraft({ participation_mode: event.target.value })}>
              {meta.modes.map((mode) => <option key={mode.value} value={mode.value}>{mode.label}（{mode.value}）</option>)}
            </Select>
          </Field>
          <Field label="所属公司 owner_entity_id" hint="行业包 taxonomy 里的实体 id，可留空。">
            <Input value={draft.owner_entity_id} onChange={(event) => setLocalDraft({ owner_entity_id: event.target.value })} maxLength={120} placeholder="例如 openai" />
          </Field>
          {!isNew && (
            <Field label="信号组 signal_group_id" hint="仅热度信号模式使用，可留空。">
              <Input value={draft.signal_group_id} onChange={(event) => setLocalDraft({ signal_group_id: event.target.value })} maxLength={120} />
            </Field>
          )}
          <Field label="抓取间隔（分钟）" hint="范围 1–1440；新建不填按后端默认（10 或 30 分钟；Jina 列表最低 10 分钟）。">
            <Input value={draft.interval_minutes} onChange={(event) => setLocalDraft({ interval_minutes: event.target.value })} inputMode="numeric" placeholder="不填使用默认值" />
          </Field>
          <Field label="标签" hint="逗号分隔，最多 30 个。">
            <Input value={draft.tagsText} onChange={(event) => setLocalDraft({ tagsText: event.target.value })} placeholder="例如 模型, 开源" />
          </Field>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex items-start justify-between gap-3 rounded-control border border-line-soft px-3 py-2.5">
            <div>
              <div className="text-ui-label font-medium text-ink-2">站内全文 site_fulltext</div>
              <p className="mt-1 text-ui-caption-lg leading-relaxed text-ink-4">默认关闭，只展示摘要和原文链接。开启需来源明确允许，会影响公开出口的展示。</p>
            </div>
            <Switch checked={draft.site_fulltext} onChange={(next) => setLocalDraft({ site_fulltext: next })} label="站内全文" />
          </div>
          <div className="flex items-start justify-between gap-3 rounded-control border border-line-soft px-3 py-2.5">
            <div>
              <div className="text-ui-label font-medium text-ink-2">再分发全文 syndicate_fulltext</div>
              <p className="mt-1 text-ui-caption-lg leading-relaxed text-ink-4">允许把全文再分发到其他出口时打开；同样需要来源明确许可。</p>
            </div>
            <Switch checked={draft.syndicate_fulltext} onChange={(next) => setLocalDraft({ syndicate_fulltext: next })} label="再分发全文" />
          </div>
        </div>

        <div className="mt-4">
          <div className="mb-1 text-ui-label font-medium text-ink-2">用途 uses</div>
          {meta.uses.length === 0 ? (
            <p className="text-ui-caption-lg text-ink-4">当前没有模块声明额外用途。</p>
          ) : (
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {meta.uses.map((use) => (
                <label key={use.key} className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-ui-label text-ink-2 lg:min-h-9">
                  <input type="checkbox" checked={draft.uses.includes(use.key)} onChange={() => toggleUse(use.key)} className="size-4 accent-[var(--accent)]" />
                  {use.label}
                </label>
              ))}
            </div>
          )}
        </div>
      </Card>

      <Card
        title="采集配置"
        description="键名由后端 config-keys.ts 按类型校验；未知或不适配当前类型的键会被拒绝保存。"
        className="mb-4"
        actions={
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant={editor === "form" ? "primary" : "secondary"} onClick={() => switchEditor("form")}>表单</Button>
            <Button size="sm" variant={editor === "json" ? "primary" : "secondary"} onClick={() => switchEditor("json")}>JSON</Button>
          </div>
        }
      >
        {hint ? (
          <div className="mb-4 rounded-control bg-bg-sunk/70 px-3 py-2.5 text-ui-label text-ink-2">
            <div className="font-medium text-ink">{hint.label}</div>
            <p className="mt-1 text-ui-caption-lg leading-relaxed text-ink-3">{hint.description}</p>
            <ul className="mt-1.5 list-disc space-y-1 pl-4 text-ui-caption-lg leading-relaxed text-ink-3">
              {hint.notes.map((note) => <li key={note}>{note}</li>)}
            </ul>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <pre className="scrollbar-thin min-w-0 flex-1 overflow-x-auto rounded-control border border-line-soft bg-surface px-2 py-1.5 font-mono text-ui-caption-lg text-ink-2">{JSON.stringify(hint.example)}</pre>
              <Button size="sm" onClick={() => applyConfig(cloneJson(hint.example))}>载入示例</Button>
            </div>
          </div>
        ) : (
          <Notice tone="info">该类型没有内置的字段说明示例，请按支持的键填写。</Notice>
        )}

        {draft.kind === "mp_account" && (
          <div className="mb-4 rounded-control border border-line-soft px-3 py-3">
            <div className="text-ui-label font-medium text-ink">从公众号文章链接解析</div>
            <p className="mt-1 text-ui-caption-lg leading-relaxed text-ink-4">
              粘贴该号任意一篇文章的链接（微信里「复制链接」，或在浏览器里打开后复制地址栏地址），点「解析」自动填入
              biz、ghid 和昵称。站内采集（wxfeed）需要先在「环境配置」里保存微信读书 Cookie 并打开
              WXFEED_COLLECT_ENABLED。
            </p>
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <Input
                value={wxLink}
                onChange={(event) => setWxLink(event.target.value)}
                placeholder="https://mp.weixin.qq.com/s?__biz=... 或 https://mp.weixin.qq.com/s/..."
                spellCheck={false}
              />
              <Button size="sm" busy={busy === "resolve"} onClick={resolveWxLink}>解析</Button>
            </div>
            {wxNote && <p className={`mt-2 text-ui-caption-lg ${wxNote.tone === "error" ? "text-hot" : wxNote.tone === "warn" ? "text-ink-3" : "text-ok"}`}>{wxNote.text}</p>}
          </div>
        )}

        {editor === "form" ? (
          <>
            {configKeys.length === 0 ? (
              <p className="text-ui-label text-ink-3">该类型没有可编辑的采集配置字段。</p>
            ) : (
              <div className="space-y-3">
                {configKeys.map((key) => {
                  const value = draft.config[key];
                  const text = formTexts[key] ?? (value === undefined ? "" : fieldText(value));
                  const complex = typeof value === "object" && value !== null;
                  return (
                    <Field key={key} label={<code className="mono">{key}</code>} error={fieldErrors[key]}>
                      {complex ? (
                        <Textarea rows={3} value={text} onChange={(event) => onFormField(key, event.target.value)} spellCheck={false} />
                      ) : (
                        <Input value={text} onChange={(event) => onFormField(key, event.target.value)} spellCheck={false} placeholder="留空表示不配置这一项" />
                      )}
                    </Field>
                  );
                })}
              </div>
            )}
            {extraKeys.length > 0 && (
              <div className="mt-3">
                <Notice tone="warn">
                  配置里有当前类型不支持的键：<code className="mono">{extraKeys.join(", ")}</code>。保存时会被后端拒绝，请在 JSON 模式里删掉或修正。
                </Notice>
              </div>
            )}
          </>
        ) : (
          <>
            <Textarea
              value={draft.configText}
              onChange={(event) => onJsonChange(event.target.value)}
              spellCheck={false}
              className="min-h-[260px]"
              aria-label="采集配置 JSON"
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={() => applyConfig(draft.config)} disabled={!!configError}>格式化</Button>
              <Button size="sm" onClick={() => applyConfig({})}>清空配置</Button>
              <span className="text-ui-caption-lg text-ink-4">JSON 必须是对象，例如 {"{\"feedUrl\": \"https://example.com/feed.xml\"}"}</span>
            </div>
            {configError && (
              <div className="mt-2">
                <Notice tone="error">采集配置 JSON 格式不正确：{configError}</Notice>
              </div>
            )}
          </>
        )}
      </Card>

      <Card
        title="预览抓取"
        description="预览会按当前填写的配置发起外部请求，只读取列表和页面，不写入文章库。X（推特）和 Jina 可能产生费用，经过回执与预算熔断并受限流限制；COLLECT_ENABLED=false 也允许手动预览。"
        className="mb-4"
        actions={
          <Button variant="primary" size="sm" onClick={runPreview} busy={busy === "preview"} disabled={!canPreview || busy !== null}>
            预览抓取
          </Button>
        }
      >
        {!canPreview && <Notice tone="info">该类型信源不支持预览抓取（支持 RSS、网页列表、JSON 列表和 X 搜索）。</Notice>}
        {preview && (
          <div>
            <div className="mb-2 text-ui-label text-ink-2">
              用时 {preview.ms} ms，取到 {preview.count} 条{preview.items.length < preview.count ? `（这里显示前 ${preview.items.length} 条）` : ""}
            </div>
            {preview.items.length === 0 ? (
              <p className="text-ui-label text-ink-3">没有取到条目，请检查地址、选择器或发布时间边界。</p>
            ) : (
              <ol className="space-y-2.5">
                {visiblePreviewItems.map((item, index) => {
                  const href = /^https?:\/\//i.test(item.url) ? item.url : null;
                  return (
                    <li key={`${item.url}-${index}`} className="rounded-control border border-line-soft px-3 py-2">
                      <div className="text-ui-label font-medium text-ink">
                        {href ? (
                          <a href={href} target="_blank" rel="noreferrer noopener" className="text-accent hover:underline">{item.title || item.url}</a>
                        ) : (item.title || item.url)}
                      </div>
                      <div className="mt-1 break-all font-mono text-ui-caption-lg text-ink-4">{item.url}</div>
                      <div className="mt-1 text-ui-caption-lg text-ink-3">
                        {item.publishedAt ? `发布时间：${fmtTime(item.publishedAt)}` : "发布时间：未提供"}
                      </div>
                      {item.excerpt && <p className="mt-1 line-clamp-3 break-words text-ui-label leading-relaxed text-ink-3">{item.excerpt}</p>}
                    </li>
                  );
                })}
              </ol>
            )}
            {preview.items.length > 5 && (
              <div className="mt-3">
                <Button size="sm" onClick={() => setPreviewOpen((open) => !open)}>
                  {previewOpen ? "收起" : `展开全部（${preview.items.length} 条）`}
                </Button>
              </div>
            )}
          </div>
        )}
      </Card>

      <Card title={isNew ? "保存" : "保存修改"} className="mb-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <Field label="修改理由" hint="选填，会写进审计记录；不填也可以保存。">
            <Input value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} placeholder="例如：订阅地址变更" />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" onClick={save} busy={busy === "save"} disabled={busy !== null}>
              {isNew ? "创建信源" : "保存修改"}
            </Button>
            <Link
              to={isNew ? "/admin/sources" : `/admin/sources/${encodeURIComponent(draft.id)}`}
              className="inline-flex h-11 items-center rounded-full border border-line-strong bg-surface px-4 text-ui-label-lg text-ink-2 hover:border-ink-4 hover:text-ink lg:h-9 touch:h-11"
              reloadDocument
            >
              放弃未保存的修改
            </Link>
          </div>
        </div>
      </Card>

      {detail && (
        <>
          <Card title={`最近抓取记录（${detail.runs.length} 次）`} className="mb-4 overflow-hidden p-0 lg:p-0">
            {detail.runs.length === 0 ? (
              <div className="px-4 py-6 text-ui-label text-ink-3">暂无抓取记录。</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] border-collapse text-left text-ui-label">
                  <thead className="bg-bg-sunk/60 text-ui-caption-lg text-ink-3">
                    <tr>
                      <th className="px-3 py-2 font-medium">开始时间</th>
                      <th className="px-3 py-2 font-medium">状态</th>
                      <th className="px-3 py-2 font-medium text-right">发现</th>
                      <th className="px-3 py-2 font-medium text-right">新增</th>
                      <th className="px-3 py-2 font-medium">详情</th>
                      <th className="px-3 py-2 font-medium">错误</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.runs.map((run) => (
                      <tr key={run.id} className="border-t border-line align-top">
                        <td className="whitespace-nowrap px-3 py-2">{fmtTime(run.started_at)}</td>
                        <td className="px-3 py-2"><Pill tone={run.status === "ok" ? "ok" : run.status === "failed" ? "error" : "neutral"}>{run.status}</Pill></td>
                        <td className="num px-3 py-2 text-right">{run.found_count ?? "—"}</td>
                        <td className="num px-3 py-2 text-right">{run.new_count ?? "—"}</td>
                        <td className="px-3 py-2 text-ui-caption-lg text-ink-3">
                          {run.detail ? [run.detail.pages !== undefined ? `页 ${run.detail.pages}` : null, run.detail.backlog !== undefined ? `积压 ${run.detail.backlog}` : null, run.detail.dropped !== undefined ? `丢弃 ${run.detail.dropped}` : null].filter(Boolean).join(" · ") || "—" : "—"}
                        </td>
                        <td className="max-w-[320px] px-3 py-2 text-ui-caption-lg text-hot">
                          <span className="break-words">{run.error ?? ""}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title={`最近入库资料（${detail.items.length} 条）`} className="mb-4 overflow-hidden p-0 lg:p-0">
            {detail.items.length === 0 ? (
              <div className="px-4 py-6 text-ui-label text-ink-3">还没有入库的资料。</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[820px] border-collapse text-left text-ui-label">
                  <thead className="bg-bg-sunk/60 text-ui-caption-lg text-ink-3">
                    <tr>
                      <th className="px-3 py-2 font-medium">标题</th>
                      <th className="px-3 py-2 font-medium">发现时间</th>
                      <th className="px-3 py-2 font-medium">处理状态</th>
                      <th className="px-3 py-2 font-medium">精选</th>
                      <th className="px-3 py-2 font-medium">可见性</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.items.map((item) => {
                      const href = /^https?:\/\//i.test(item.url) ? item.url : null;
                      return (
                        <tr key={item.id} className="border-t border-line align-top">
                          <td className="max-w-[420px] px-3 py-2">
                            {href ? (
                              <a href={href} target="_blank" rel="noreferrer noopener" className="break-words text-accent hover:underline">{item.title_zh || item.title}</a>
                            ) : (
                              <span className="break-words">{item.title_zh || item.title}</span>
                            )}
                            {item.title_zh && <div className="mt-0.5 break-words text-ui-caption-lg text-ink-4">{item.title}</div>}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2 text-ink-3">{fmtTime(item.discovered_at)}</td>
                          <td className="whitespace-nowrap px-3 py-2">{item.processing_state}</td>
                          <td className="whitespace-nowrap px-3 py-2">{item.selected === true ? "精选" : item.selected === false ? "未选" : "—"}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-ink-3">{item.visibility ?? "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title={`审计历史（${detail.history.length} 条）`} description="敏感配置在历史里同样脱敏显示。">
            {detail.history.length === 0 ? (
              <p className="text-ui-label text-ink-3">暂无审计记录。</p>
            ) : (
              <div className="space-y-2">
                {detail.history.map((entry, index) => (
                  <details key={`${entry.created_at}-${index}`} className="rounded-control border border-line-soft px-3 py-2">
                    <summary className="flex cursor-pointer flex-wrap items-center gap-2 text-ui-label">
                      <span className="font-mono text-ui-caption-lg text-ink-4">{fmtTime(entry.created_at)}</span>
                      <span className="font-medium text-ink">{entry.actor}</span>
                      <Pill tone="neutral">{entry.action}</Pill>
                      {entry.reason && <span className="text-ink-3">理由：{entry.reason}</span>}
                    </summary>
                    <div className="mt-2 grid grid-cols-1 gap-2 lg:grid-cols-2">
                      <AuditBlock label="变更前" value={entry.before} />
                      <AuditBlock label="变更后" value={entry.after} />
                    </div>
                  </details>
                ))}
              </div>
            )}
          </Card>
        </>
      )}
    </>
  );
}

function AuditBlock({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="min-w-0">
      <div className="mb-1 text-ui-caption-lg text-ink-4">{label}</div>
      <pre className="scrollbar-thin max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-control bg-bg-sunk p-2 font-mono text-ui-caption-lg text-ink-2">
        {value === null || value === undefined ? "—" : JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}
