// 微信读书 Web 通道的采集客户端。需要登录态（管理页或 WEREAD_COOKIE 配置的完整 Cookie）：
//   GET /api/mp/cover?bookId=MP_WXS_<数字>   —— 该公众号最新一篇文章（reviewId、标题、封面、时间）
//   GET /web/mp/content?reviewId=<reviewId>  —— 文章页 HTML，正文在 #js_content（回退 .rich_media_content）；
//     部分文章这里返回分享变体页（share_content_page，正文前端加载），改跟页面里 content_url 直抓原文标准页。
// 认证/风控错误码：-2010 未登录、-2012 登录超时、-2041 风控拦截——一律不重试，交给调用方告警。
// Cookie 是滚动的会话：响应的 Set-Cookie 会更新 wr_skey 等，进程内合并进 jar（内存，不回写存储）。
import { guardedFetch } from "@aihot/backend/lib/http-fetch";

export const WEREAD_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
/** 认证或风控错误：-2010 未登录/用户不存在、-2012 登录超时、-2041 风控拦截。 */
export const WEREAD_AUTH_CODES = new Set([-2010, -2012, -2041]);

export class WereadError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
  /** Cookie 失效或被风控：不重试，重新导出 Cookie 才能恢复。 */
  get auth(): boolean {
    return WEREAD_AUTH_CODES.has(this.code);
  }
}

export interface WereadCover {
  reviewId: string;
  title: string;
  cover?: string;
  /** 发布时间（秒级 Unix 时间戳）；响应里没有时缺省，由调用方按未知日期处理。 */
  createTime?: number;
}

/** 在嵌套响应里按键名取第一个出现的标量值（cover 的字段嵌在深层对象里）。 */
function findValue(value: unknown, key: string): unknown {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findValue(item, key);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!value || typeof value !== "object") return undefined;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === key) return v;
    const found = findValue(v, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** cover 响应里的错误码：顶层或 data 里都有形态。 */
function responseErrorCode(data: unknown): number | null {
  const top = findValue(data, "errcode");
  const code = typeof top === "number" ? top : Number(top);
  return Number.isFinite(code) && code !== 0 ? code : null;
}

export class WereadClient {
  #jar: Map<string, string>;
  #base: string;

  constructor(cookie: string, base = "https://weread.qq.com") {
    this.#jar = new Map(parseCookiePairs(cookie));
    this.#base = base.replace(/\/+$/, "");
  }

  /** 当前 jar 里的 Cookie（随响应滚动更新）。 */
  get cookie(): string {
    return [...this.#jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  private mergeSetCookie(headers: Headers): void {
    for (const line of headers.getSetCookie()) {
      const [pair] = line.split(";");
      const eq = pair?.indexOf("=");
      if (!pair || eq <= 0) continue;
      this.#jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }

  private async request(url: string, opts: { timeoutMs?: number; maxBytes?: number } = {}): Promise<string> {
    const res = await guardedFetch(`${this.#base}${url}`, {
      headers: { cookie: this.cookie, "user-agent": WEREAD_UA, referer: "https://weread.qq.com/", accept: "*/*" },
      timeoutMs: opts.timeoutMs ?? 25_000,
      maxBytes: opts.maxBytes ?? 12 * 1024 * 1024,
      maxRedirects: 3,
    });
    this.mergeSetCookie(res.headers);
    if (res.status !== 200) throw new WereadError(-1, `微信读书接口返回 HTTP ${res.status}`);
    return res.text();
  }

  /** 某公众号最新一篇文章。 */
  async cover(bookId: string): Promise<WereadCover> {
    const text = await this.request(`/api/mp/cover?bookId=${encodeURIComponent(bookId)}`);
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new WereadError(-1, "cover 响应不是 JSON");
    }
    const code = responseErrorCode(data);
    if (code !== null) throw new WereadError(code, `微信读书 cover 返回错误码 ${code}`);
    const reviewId = findValue(data, "reviewId");
    if (typeof reviewId !== "string" || !reviewId) throw new WereadError(-1, "cover 响应里没有 reviewId");
    const createTime = findValue(data, "createTime") ?? findValue(data, "publishTime") ?? findValue(data, "time");
    return {
      reviewId,
      title: typeof findValue(data, "title") === "string" ? String(findValue(data, "title")) : "",
      cover: typeof findValue(data, "cover") === "string" ? String(findValue(data, "cover")) : undefined,
      createTime: typeof createTime === "number" ? createTime : Number.isFinite(Number(createTime)) ? Number(createTime) : undefined,
    };
  }

  /** 最新文章的正文与页面声明的发布时间。微信读书把文章页转出来；遇到分享变体页（share_content_page，
   *  正文由前端加载）时，跟页面里 content_url 指回的原文标准页直抓一次。 */
  async contentPage(reviewId: string): Promise<{ bodyHtml: string | null; publishTime: string | null }> {
    const text = await this.request(`/web/mp/content?reviewId=${encodeURIComponent(reviewId)}`, { maxBytes: 16 * 1024 * 1024 });
    const body = extractArticleBody(text);
    const publishTime = extractPublishTime(text);
    if (body) return { bodyHtml: body, publishTime };
    const link = extractOriginalLink(text);
    if (!link) return { bodyHtml: null, publishTime };
    const page = await fetchOriginalPage(link);
    if (!page) return { bodyHtml: null, publishTime };
    return { bodyHtml: extractArticleBody(page), publishTime: extractPublishTime(page) ?? publishTime };
  }
}

/** 把 Cookie 字符串拆成键值（响应头解析出的成对片段也能直接进）。 */
function parseCookiePairs(value: string): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (const part of (value ?? "").split(/;|\n/)) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (name && val !== undefined) pairs.push([name, val]);
  }
  return pairs;
}

/** 从 `<div id="js_content"…>` 起按 div 配对取完整块（非贪婪正则会在嵌套 div 处截断）。 */
function balancedDiv(html: string, markerAt: number): string | null {
  // 标记本身落在 div 的开标签里：起点回退到包含它的 `<div`，深度从 1 开始。
  const start = html.lastIndexOf("<div", markerAt);
  if (start < 0) return null;
  const openEnd = html.indexOf(">", start);
  if (openEnd < 0) return null;
  let depth = 1;
  const tag = /<div\b[^>]*>|<\/div>/gi;
  tag.lastIndex = openEnd + 1;
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    if (m[0].startsWith("</")) depth -= 1;
    else depth += 1;
    if (depth === 0) return html.slice(start, m.index + m[0].length);
  }
  return null;
}

/** 从文章页 HTML 里提取正文容器（#js_content，回退 .rich_media_content）。 */
export function extractArticleBody(html: string): string | null {
  for (const marker of [/id="js_content"/, /class="[^"]*rich_media_content[^"]*"/]) {
    const at = marker.exec(html);
    if (!at) continue;
    const block = balancedDiv(html, at.index);
    if (!block) continue;
    // 纯壳容器（剥完标签一个字没有、也没有图）不算正文；图片消息的块里有 <img>。
    const text = block.replace(/<[^>]+>/g, "").trim();
    if (text.length > 0 || /<img\b/i.test(block)) return block;
  }
  return null;
}

/** 文章页声明的发布时间：标准页是 `var createTime = '2026-12-30 11:33'`（北京时间原文，解析交给
 *  readPublicationDate）；分享变体页只有 `window.ct`（秒级 Unix 时间戳），转成 ISO 返回。解析不了的返回 null。 */
export function extractPublishTime(html: string): string | null {
  const m = /var createTime = ['"]([^'"]{4,40}?)['"]/.exec(html);
  if (m) return m[1]!;
  const ct = /window\.ct = ['"](\d{9,12})['"]/.exec(html);
  return ct ? new Date(Number(ct[1]) * 1000).toISOString() : null;
}

/** 分享变体页里指回原文标准页的链接（content_url）。只跟微信域名的链接：页面内容来自外部公众号，
 *  不能把采集器变成对任意地址的抓取器。 */
export const MP_ARTICLE_HOSTS = new Set(["mp.weixin.qq.com"]);

export function extractOriginalLink(html: string): string | null {
  const raw = /content_url: '([^']+)'/.exec(html)?.[1];
  if (!raw) return null;
  const link = raw.replace(/\\x26amp;/g, "&").replace(/&amp;/g, "&");
  try {
    const host = new URL(link).hostname;
    if (!MP_ARTICLE_HOSTS.has(host)) return null;
  } catch {
    return null;
  }
  return link;
}

/** 直抓原文标准页：不带微信读书 Cookie（那是另一个域名的会话，不该泄露出去）。 */
async function fetchOriginalPage(link: string): Promise<string | null> {
  const res = await guardedFetch(link, {
    headers: { "user-agent": WEREAD_UA, accept: "text/html,*/*" },
    timeoutMs: 25_000,
    maxBytes: 16 * 1024 * 1024,
    maxRedirects: 3,
  });
  if (res.status !== 200) return null;
  return res.text();
}
