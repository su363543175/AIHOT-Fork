import { reportIssueName } from "@aihot/contracts/reports";
import { SITE } from "@aihot/site";
import { config, credential } from "../config.ts";
import { sql } from "../db.ts";
import { dailyUrl, periodUrl } from "../publication/links.ts";
import { loadReport } from "../publication/reports.ts";
import { dueDaily, dueMonthly, dueWeekly } from "../reports/compose.ts";
import { deliverContent, FEISHU_REPORT_TARGET } from "./deliver.ts";

const paragraph = (content: string) => ({ tag: "div", text: { tag: "plain_text", content } });
const button = (label: string, url: string) => ({
  tag: "button", type: "primary", text: { tag: "plain_text", content: label }, behaviors: [{ type: "open_url", default_url: url }],
});
type CardElement = ReturnType<typeof paragraph> | ReturnType<typeof button>;

const card = (title: string, elements: CardElement[]) => ({
  schema: "2.0", header: { title: { tag: "plain_text", content: title } }, body: { elements },
});

const reportButton = { daily: "查看本期日报", weekly: "查看本期周报", monthly: "查看本期月报" } as const;

function reportLinkCard(kind: "daily" | "weekly" | "monthly", key: string) {
  const url = kind === "daily" ? dailyUrl(key) : periodUrl(kind, key);
  return card(reportIssueName(SITE.name, kind, key), [paragraph(`查看链接：${url}`), button(reportButton[kind], url)]);
}

export function reportPushConfigured(): boolean {
  return config.feishuContentPushEnabled && !!credential("integrations", "FEISHU_REPORT_WEBHOOK_URL");
}

export async function pushDueReports(now = new Date()) {
  const results: Record<string, string> = {};
  if (!reportPushConfigured()) return results;
  const due = { daily: dueDaily(now), weekly: dueWeekly(now), monthly: dueMonthly(now) };
  for (const kind of ["daily", "weekly", "monthly"] as const) {
    const key = due[kind];
    const subjectId = `${kind}:${key}`;
    const dedupeKey = `report:${subjectId}`;
    const [issue] = await sql<{ created_at: Date }[]>`
      SELECT r.created_at FROM reports r JOIN notify_targets t ON t.key = ${FEISHU_REPORT_TARGET}
      WHERE r.kind = ${kind} AND r.key = ${key} AND t.enabled
        AND (t.enabled_at IS NULL OR r.created_at >= t.enabled_at)
        AND NOT EXISTS (SELECT 1 FROM deliveries d WHERE d.target_key = t.key AND d.dedupe_key = ${dedupeKey})`;
    if (!issue) continue;
    const report = await loadReport(kind, key);
    if (!report) continue;
    const [delivery] = await deliverContent({
      subjectKind: "report", subjectId, dedupeKey, contentAt: issue.created_at, card: reportLinkCard(kind, key),
    });
    if (delivery) results[subjectId] = delivery.status;
  }
  return results;
}
