// Source list page: filters (URL query), statistics, pagination and links to the detail/new page.
// Rows come straight from admin/sources.ts listSources; the page never computes its own statistics.
import { data as routeData, useLoaderData, useLocation } from "react-router";
import { adminPageGet, GRAY_HEADERS } from "../../../apps/web/app/lib/admin.server.ts";
import { Link } from "../../../apps/web/app/lib/link.tsx";
import { pageMeta } from "../../../apps/web/app/lib/seo.ts";
import type { SourceMeta, SourcesList, SourceRow } from "../shared/contracts.ts";
import { KIND_LABEL } from "../shared/source-hints.ts";
import {
  AdminErrorBoundary, Button, Card, fmtTime, inputClass, LogoutButton, PageHeader, Pill, Select,
} from "./ui.tsx";

export function meta() {
  return pageMeta({ locale: "zh", title: "信源管理", path: "/admin/sources", noindex: true, nofollow: true });
}

export const headers = () => ({ ...GRAY_HEADERS, "X-Robots-Tag": "noindex, nofollow" });

export function ErrorBoundary() {
  return <AdminErrorBoundary />;
}

const FILTER_KEYS = ["q", "kind", "health", "enabled", "mode", "use", "page"] as const;

export async function loader({ request }: { request: Request }) {
  const url = new URL(request.url);
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const raw = url.searchParams.get(key)?.trim();
    if (!raw) continue;
    if (key === "page") {
      const page = Number(raw);
      params.set("page", String(Number.isInteger(page) && page > 0 ? page : 1));
    } else {
      params.set(key, raw);
    }
  }
  const qs = params.toString();
  const [meta, list] = await Promise.all([
    adminPageGet<SourceMeta>(request, "/api/modules/admin-console/sources/meta"),
    adminPageGet<SourcesList>(request, `/api/modules/admin-console/sources${qs ? `?${qs}` : ""}`),
  ]);
  return routeData({ meta, list }, { headers: GRAY_HEADERS });
}

const HEALTH: Record<string, { label: string; tone: "ok" | "warn" | "error" | "neutral" }> = {
  ok: { label: "正常", tone: "ok" },
  unknown: { label: "未知", tone: "neutral" },
  degraded: { label: "降级", tone: "warn" },
  failing: { label: "失败", tone: "error" },
  paused: { label: "已暂停", tone: "neutral" },
};

const MODE_LABEL: Record<string, string> = {
  editorial: "编辑精选",
  hot_signal: "热度信号",
  isolated: "独立展示",
};

function healthOf(value: string) {
  return HEALTH[value] ?? { label: value, tone: "neutral" as const };
}

function kindLabel(kind: string): string {
  return KIND_LABEL[kind] ?? kind;
}

function pageHref(search: string, page: number): string {
  const current = new URLSearchParams(search);
  const kept = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    if (key === "page") continue;
    const value = current.get(key);
    if (value) kept.set(key, value);
  }
  if (page > 1) kept.set("page", String(page));
  const qs = kept.toString();
  return `/admin/sources${qs ? `?${qs}` : ""}`;
}

export default function SourcesPage() {
  const { meta, list } = useLoaderData() as { meta: SourceMeta; list: SourcesList };
  const { search } = useLocation();
  const query = new URLSearchParams(search);
  const totalPages = Math.max(1, Math.ceil(list.totals.total / 100));

  return (
    <>
      <PageHeader
        title="信源管理"
        description="查看、暂停、恢复和试抓信源；新增信源前先预览抓取，确认能取到内容再保存。"
        actions={
          <>
            <LogoutButton />
            <Link to="/admin/sources/new" className="inline-flex h-11 items-center rounded-full bg-accent px-4 text-ui-label-lg font-medium text-accent-contrast hover:bg-accent-ink lg:h-9 touch:h-11">
              新增信源
            </Link>
          </>
        }
      />

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatCard label="信源总数" value={list.totals.total} />
        <StatCard label="已启用" value={list.totals.enabled} tone="ok" />
        <StatCard label="连续失败" value={list.totals.failing} tone={list.totals.failing ? "error" : undefined} />
        <StatCard label="降级" value={list.totals.degraded} tone={list.totals.degraded ? "warn" : undefined} />
      </div>

      <Card className="mb-4">
        <form method="get" action="/admin/sources" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <label className="col-span-2 block">
            <span className="mb-1 block text-ui-caption-lg text-ink-3">关键字</span>
            <input name="q" defaultValue={query.get("q") ?? ""} placeholder="名称、ID 或配置内容" className={inputClass} />
          </label>
          <label className="block">
            <span className="mb-1 block text-ui-caption-lg text-ink-3">类型</span>
            <Select name="kind" defaultValue={query.get("kind") ?? ""}>
              <option value="">全部类型</option>
              {meta.kinds.map((kind) => (
                <option key={kind.value} value={kind.value}>{kindLabel(kind.value)}（{kind.value}）</option>
              ))}
            </Select>
          </label>
          <label className="block">
            <span className="mb-1 block text-ui-caption-lg text-ink-3">健康度</span>
            <Select name="health" defaultValue={query.get("health") ?? ""}>
              <option value="">全部</option>
              {Object.entries(HEALTH).map(([key, value]) => (
                <option key={key} value={key}>{value.label}</option>
              ))}
            </Select>
          </label>
          <label className="block">
            <span className="mb-1 block text-ui-caption-lg text-ink-3">启用状态</span>
            <Select name="enabled" defaultValue={query.get("enabled") ?? ""}>
              <option value="">全部</option>
              <option value="true">已启用</option>
              <option value="false">已暂停</option>
            </Select>
          </label>
          <label className="block">
            <span className="mb-1 block text-ui-caption-lg text-ink-3">参与模式</span>
            <Select name="mode" defaultValue={query.get("mode") ?? ""}>
              <option value="">全部</option>
              {meta.modes.map((mode) => (
                <option key={mode.value} value={mode.value}>{mode.label}</option>
              ))}
            </Select>
          </label>
          <label className="block">
            <span className="mb-1 block text-ui-caption-lg text-ink-3">用途</span>
            <Select name="use" defaultValue={query.get("use") ?? ""}>
              <option value="">全部</option>
              {meta.uses.map((use) => (
                <option key={use.key} value={use.key}>{use.label}</option>
              ))}
            </Select>
          </label>
          <div className="col-span-2 flex items-end gap-2 lg:col-span-4">
            <Button type="submit" variant="primary" size="sm">筛选</Button>
            <Link to="/admin/sources" className="inline-flex h-11 items-center rounded-full border border-line-strong bg-surface px-3.5 text-ui-caption-lg text-ink-2 hover:border-ink-4 hover:text-ink lg:h-8 touch:h-11">
              清除筛选
            </Link>
            {query.toString() && <span className="text-ui-caption-lg text-ink-4">已按条件筛选，共列出当前页 {list.rows.length} 条</span>}
          </div>
        </form>
      </Card>

      <Card className="overflow-hidden p-0 lg:p-0">
        {list.rows.length === 0 ? (
          <div className="px-4 py-12 text-center text-ui-label text-ink-3">没有符合条件的信源。</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1180px] border-collapse text-left text-ui-label">
              <thead className="bg-bg-sunk/60 text-ui-caption-lg text-ink-3">
                <tr>
                  <th className="whitespace-nowrap px-3 py-2.5 font-medium">名称 / ID</th>
                  <th className="whitespace-nowrap px-3 py-2.5 font-medium">类型</th>
                  <th className="whitespace-nowrap px-3 py-2.5 font-medium">分级</th>
                  <th className="whitespace-nowrap px-3 py-2.5 font-medium">状态</th>
                  <th className="whitespace-nowrap px-3 py-2.5 font-medium">健康度</th>
                  <th className="whitespace-nowrap px-3 py-2.5 font-medium text-right">连续失败</th>
                  <th className="whitespace-nowrap px-3 py-2.5 font-medium text-right">间隔（分）</th>
                  <th className="whitespace-nowrap px-3 py-2.5 font-medium">最近成功</th>
                  <th className="whitespace-nowrap px-3 py-2.5 font-medium">最近抓取</th>
                  <th className="whitespace-nowrap px-3 py-2.5 font-medium text-right">近 7 天入库</th>
                  <th className="whitespace-nowrap px-3 py-2.5 font-medium text-right">近 30 天精选</th>
                  <th className="whitespace-nowrap px-3 py-2.5 font-medium">下次抓取</th>
                  <th className="whitespace-nowrap px-3 py-2.5 font-medium">最近错误</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((row) => (
                  <SourceRowView key={row.id} row={row} useLabels={list.useLabels} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-ui-label text-ink-3">
        <div>
          第 {list.page} / {totalPages} 页 · 每页 100 条 · 共 {list.totals.total} 个信源
        </div>
        <div className="flex items-center gap-2">
          {list.page > 1 ? (
            <Link to={pageHref(search, list.page - 1)} className="inline-flex h-11 items-center rounded-full border border-line-strong bg-surface px-3.5 text-ui-label text-ink-2 hover:border-ink-4 lg:h-9 touch:h-11">
              上一页
            </Link>
          ) : (
            <span className="inline-flex h-11 items-center rounded-full border border-line-soft px-3.5 text-ui-label text-ink-4 lg:h-9">上一页</span>
          )}
          {list.page < totalPages ? (
            <Link to={pageHref(search, list.page + 1)} className="inline-flex h-11 items-center rounded-full border border-line-strong bg-surface px-3.5 text-ui-label text-ink-2 hover:border-ink-4 lg:h-9 touch:h-11">
              下一页
            </Link>
          ) : (
            <span className="inline-flex h-11 items-center rounded-full border border-line-soft px-3.5 text-ui-label text-ink-4 lg:h-9">下一页</span>
          )}
        </div>
      </div>
    </>
  );
}

function StatCard({ label, value, tone }: { label: string; value: number; tone?: "ok" | "warn" | "error" }) {
  const color = tone === "ok" ? "text-ok" : tone === "warn" ? "text-amber-ink" : tone === "error" ? "text-hot" : "text-ink";
  return (
    <div className="card px-4 py-3">
      <div className="text-ui-caption-lg text-ink-4">{label}</div>
      <div className={`num mt-1 text-ui-heading font-bold ${color}`}>{value}</div>
    </div>
  );
}

function SourceRowView({ row, useLabels }: { row: SourceRow; useLabels: Record<string, string> }) {
  const health = healthOf(row.health);
  return (
    <tr className="border-t border-line align-top hover:bg-bg-sunk/40">
      <td className="px-3 py-2.5">
        <Link to={`/admin/sources/${encodeURIComponent(row.id)}`} className="font-medium text-accent hover:underline">{row.name}</Link>
        <div className="mono mt-0.5 text-ui-caption-lg text-ink-4">{row.id}</div>
        {row.uses.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {row.uses.map((use) => <Pill key={use} tone="accent">{useLabels[use] ?? use}</Pill>)}
          </div>
        )}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5">
        {kindLabel(row.kind)}
        <div className="mono text-ui-caption-lg text-ink-4">{row.kind}</div>
      </td>
      <td className="whitespace-nowrap px-3 py-2.5">
        <span className="mono">{row.tier}</span>
        {row.selection_class && <div className="text-ui-caption-lg text-ink-4">{row.selection_class}</div>}
        <div className="text-ui-caption-lg text-ink-4">{MODE_LABEL[row.participation_mode] ?? row.participation_mode}</div>
      </td>
      <td className="whitespace-nowrap px-3 py-2.5">
        <Pill tone={row.enabled ? "ok" : "neutral"}>{row.enabled ? "启用" : "暂停"}</Pill>
      </td>
      <td className="whitespace-nowrap px-3 py-2.5">
        <Pill tone={health.tone}>{health.label}</Pill>
      </td>
      <td className={`num whitespace-nowrap px-3 py-2.5 text-right ${row.fail_count >= 5 ? "text-hot" : ""}`}>{row.fail_count}</td>
      <td className="num whitespace-nowrap px-3 py-2.5 text-right">{row.interval_minutes}</td>
      <td className="whitespace-nowrap px-3 py-2.5 text-ink-3">{fmtTime(row.last_ok_at)}</td>
      <td className="whitespace-nowrap px-3 py-2.5 text-ink-3">{fmtTime(row.last_fetch_at)}</td>
      <td className="num whitespace-nowrap px-3 py-2.5 text-right">{row.items_7d}</td>
      <td className="num whitespace-nowrap px-3 py-2.5 text-right">{row.selected_30d}</td>
      <td className="whitespace-nowrap px-3 py-2.5 text-ink-3">{fmtTime(row.next_fetch_at)}</td>
      <td className="max-w-[220px] px-3 py-2.5">
        {row.last_error ? <span className="block truncate text-ui-caption-lg text-hot" title={row.last_error}>{row.last_error}</span> : <span className="text-ink-4">—</span>}
      </td>
    </tr>
  );
}
