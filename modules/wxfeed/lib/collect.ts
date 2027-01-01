// 微信公众号信源（kind = mp_account）的站内采集：微信读书通道。每轮对每个启用的信源取最新一
// 篇文章（历史文章回补不了：微信读书的文章列表接口已被服务端封禁），新条目连同正文（可取到时）
// 走与引擎采集、ingest 相同的 upsertMaterial 入库——判重、旧文不刷屏、精选、归组全部复用。
// 开关：COLLECT_ENABLED（采集总闸）与 WXFEAD_COLLECT_ENABLED（本通道）都为 true 才定时跑；
// 后台"立即抓取"不走总闸，但同样需要 Cookie。
import { collectionEnabled } from "@aihot/backend/config";
import { queueProcessing } from "@aihot/backend/jobs/content";
import { collapseWhitespace, stripTags } from "@aihot/backend/lib/text";
import { sanitizeBody } from "@aihot/backend/content/sanitize";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { readPublicationDate } from "@aihot/backend/sources/dates";
import { runtimeBool, runtimeEnv } from "@aihot/backend/runtime-config";
import { sql } from "@aihot/backend/db";
import { articleUrlFromReviewId, bookIdFromBiz } from "./book-id.ts";
import { WereadClient, WereadError, type WereadCover } from "./weread.ts";

/** 信源之间、正文请求之间的最小间隔（秒）：微信读书有访问频率限制。 */
const REQUEST_INTERVAL_MS = 2_000;

export const wxfeedCollectEnabled = () => runtimeBool("WXFEED_COLLECT_ENABLED", false);
/** 微信读书 Cookie：管理页保存值优先于环境变量（runtimeEnv 的读取顺序就是 DB 覆盖 → env）。 */
export const wereadCookie = (): string | null => runtimeEnv("WEREAD_COOKIE") ?? null;

export interface WxfeedRun {
  sources: number;
  created: number;
  skipped: number;
  /** 信源 ID → 说明（未配置 Cookie、cover 没有 reviewId 等），随运行结果进 job_runs。 */
  notes: Record<string, string>;
  /** 因认证/风控错误中断时，出错的信源与错误码。 */
  authError?: { sourceId: string; code: number };
}

interface MpSourceRow {
  id: string;
  name: string;
  participation_mode: string;
  config: { biz?: unknown; nickname?: unknown };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** 单个信源的最新文章入库；返回 created/skipped 和给后台看的一条说明。 */
export async function collectWxfeedSource(source: MpSourceRow, client: WereadClient): Promise<{ created: boolean; note: string }> {
  const biz = typeof source.config?.biz === "string" ? source.config.biz : "";
  const bookId = bookIdFromBiz(biz);
  let cover: WereadCover;
  try {
    cover = await client.cover(bookId);
  } catch (error) {
    if (error instanceof WereadError) throw error;
    throw new Error(`cover 请求失败: ${error instanceof Error ? error.message : String(error)}`);
  }
  const url = articleUrlFromReviewId(cover.reviewId);
  // 正文已确认的条目不再发起正文请求（cover 每次只给最新一篇，重复出现是常态）。
  const [known] = await sql<{ id: string; body_status: string }[]>`SELECT id, body_status FROM articles WHERE source_id = ${source.id} AND url = ${url} LIMIT 1`;
  if (known?.body_status === "ok") return { created: false, note: "无更新" };

  // 新条目，或正文还没抓到的旧条目（上次失败、微信读书临时拒绝），这一轮再取一次正文。
  let bodyHtml: string | null = null;
  let bodyText: string | null = null;
  let publishTime: string | null = null;
  try {
    const page = await client.contentPage(cover.reviewId);
    publishTime = page.publishTime;
    if (page.bodyHtml) {
      bodyHtml = sanitizeBodyHtml(page.bodyHtml, url);
      bodyText = bodyHtml ? collapseWhitespace(stripTags(bodyHtml)) || null : null;
    }
  } catch (error) {
    if (error instanceof WereadError && error.auth) throw error;
    // 正文失败不阻塞条目入库；认证/风控错误除外——那是凭据问题，整个通道都得停。
  }
  const title = collapseWhitespace(cover.title) || url;
  const when = readPublicationDate(
    publishTime ?? (typeof cover.createTime === "number" && cover.createTime > 0 ? new Date(cover.createTime * 1000).toISOString() : null),
    "+08:00",
  );
  if (known) {
    // 补抓：正文和发布时间都没拿到新的，这一轮就没有可修订的内容，等下一轮。
    if (!bodyHtml && !when.publishedAt) return { created: false, note: "正文仍未取到，下一轮重试" };
    const res = await upsertMaterial({
      sourceId: source.id,
      url,
      title,
      author: typeof source.config?.nickname === "string" && source.config.nickname ? source.config.nickname : null,
      publishedAt: when.publishedAt,
      publicationTime: when.publicationTime,
      ...(bodyHtml ? { bodyHtml, bodyText, bodyStatus: "ok" as const } : {}),
      ...(bodyText ? { excerpt: bodyText.slice(0, 2000) } : {}),
      via: "wxfeed",
    });
    if (res.processingNeeded) await queueProcessing(res.articleId);
    return { created: false, note: bodyHtml ? `补抓正文：${title}` : `补记发布时间：${title}` };
  }

  const res = await upsertMaterial({
    sourceId: source.id,
    url,
    title,
    author: typeof source.config?.nickname === "string" && source.config.nickname ? source.config.nickname : null,
    publishedAt: when.publishedAt,
    publicationTime: when.publicationTime,
    ...(bodyHtml ? { bodyHtml, bodyText, bodyStatus: "ok" as const } : {}),
    ...(bodyText ? { excerpt: bodyText.slice(0, 2000) } : {}),
    ...(cover.cover ? { media: [{ kind: "image" as const, url: cover.cover }] } : {}),
    raw: { reviewId: cover.reviewId, bookId },
    via: "wxfeed",
  });
  if (res.processingNeeded) await queueProcessing(res.articleId);
  return { created: res.created, note: res.created ? `新文章：${title}` : "无更新" };
}

/** 正文容器先过站内统一的清洗（图片地址、脚本、样式），再入库。 */
function sanitizeBodyHtml(html: string, base: string): string | null {
  return sanitizeBody(html, base) || null;
}

/** 定时采集一轮全部启用的公众号信源。 */
export async function collectWxfeedSources(): Promise<WxfeedRun> {
  const run: WxfeedRun = { sources: 0, created: 0, skipped: 0, notes: {} };
  const cookie = wereadCookie();
  if (!cookie) {
    run.notes["wxfeed"] = "未配置微信读书 Cookie（后台运行时配置或 WEREAD_COOKIE），未采集";
    return run;
  }
  const sources = await sql<MpSourceRow[]>`
    SELECT id, name, participation_mode, config FROM sources
    WHERE enabled AND kind = 'mp_account' AND config->>'biz' <> '' ORDER BY id`;
  if (!sources.length) {
    run.notes["wxfeed"] = "没有启用的微信公众号信源";
    return run;
  }
  const client = new WereadClient(cookie);
  for (const source of sources) {
    run.sources += 1;
    try {
      const result = await collectWxfeedSource(source, client);
      if (result.created) run.created += 1;
      else run.skipped += 1;
      run.notes[source.id] = result.note;
      await sql`UPDATE sources SET last_fetch_at = now(), last_ok_at = now(), health = 'ok', fail_count = 0 WHERE id = ${source.id}`;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      run.notes[source.id] = message;
      if (error instanceof WereadError && error.auth) {
        run.authError = { sourceId: source.id, code: error.code };
        await sql`UPDATE sources SET last_fetch_at = now(), last_error = ${`微信读书认证/风控错误 ${error.code}，Cookie 失效或被拦截`}, fail_count = fail_count + 1 WHERE id = ${source.id}`;
        // 凭据失效影响整个通道：立即中断本轮，其余信源这轮不再请求（错误码不会因为换号变好）。
        return run;
      }
      await sql`UPDATE sources SET last_fetch_at = now(), last_error = ${message}, fail_count = fail_count + 1 WHERE id = ${source.id}`;
    }
    await sleep(REQUEST_INTERVAL_MS);
  }
  return run;
}

/** 后台"立即抓取"单个 mp_account 信源（sourceKinds.fetchNow 的返回值会记入审计）。 */
export async function fetchWxfeedSourceNow(source: { id: string; config: Record<string, unknown> }): Promise<Record<string, unknown>> {
  const cookie = wereadCookie();
  if (!cookie) return { ok: false, note: "未配置微信读书 Cookie（后台运行时配置或 WEREAD_COOKIE）" };
  const config = source.config as { biz?: unknown; nickname?: unknown };
  if (typeof config.biz !== "string" || !config.biz) return { ok: false, note: "信源配置缺少 biz（保存时先解析公众号文章链接）" };
  const client = new WereadClient(cookie);
  try {
    const result = await collectWxfeedSource({ id: source.id, name: source.id, participation_mode: "editorial", config }, client);
    await sql`UPDATE sources SET last_fetch_at = now(), last_ok_at = now(), health = 'ok', fail_count = 0 WHERE id = ${source.id}`;
    return { ok: true, created: result.created, note: result.note };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await sql`UPDATE sources SET last_fetch_at = now(), last_error = ${message}, fail_count = fail_count + 1 WHERE id = ${source.id}`;
    return { ok: false, note: message };
  }
}

// collectWxfeedSources 的调用方（worker 的 schedule `when` 与这里重复判断总闸，保证手动触发也守规矩）。
export const wxfeedScheduleDue = (): boolean => collectionEnabled() && wxfeedCollectEnabled();
