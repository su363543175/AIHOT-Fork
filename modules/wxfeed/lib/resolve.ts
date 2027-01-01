// 从公众号文章链接解析出公众号信息（biz、bookId、ghid、昵称），供后台创建 mp_account 信源。
// 长链（query 带 __biz）一步可得；短链先抓一次文章页，从页面脚本变量里取 ghid 和昵称，
// 部分页面形态也带 var biz。链接里既没有 __biz、页面也没给时，明确提示改用长链。
// 配置了微信读书 Cookie 时，顺手用 cover 校验 bookId，回显最新文章标题让管理员确认没解析错号。
import { guardedFetch } from "@aihot/backend/lib/http-fetch";
import { runtimeEnv } from "@aihot/backend/runtime-config";
import { bookIdFromBiz } from "./book-id.ts";
import { extractAccountFromPage, parseBizFromUrl } from "./link.ts";
import { WereadClient } from "./weread.ts";

export interface WxResolveResult {
  ok: boolean;
  error?: string;
  biz?: string;
  bookId?: string;
  ghid?: string;
  nickname?: string;
  /** Cookie 已配置时，该号最新一篇文章的标题（bookId 校验）。 */
  latestTitle?: string;
}

const ARTICLE_PAGE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

const mpArticleUrl = (url: string): boolean => {
  try {
    const parsed = new URL(url);
    return parsed.hostname === "mp.weixin.qq.com" && /^\/s/.test(parsed.pathname);
  } catch {
    return false;
  }
};

export async function resolveWxAccount(input: string): Promise<WxResolveResult> {
  const url = (input ?? "").trim();
  if (!mpArticleUrl(url)) {
    return { ok: false, error: "请粘贴 mp.weixin.qq.com/s 开头的公众号文章链接" };
  }
  const result: WxResolveResult = { ok: true };
  let biz = parseBizFromUrl(url);
  const warnings: string[] = [];
  try {
    const page = await guardedFetch(url, { headers: { "user-agent": ARTICLE_PAGE_UA }, timeoutMs: 15_000, maxBytes: 8 * 1024 * 1024 });
    if (page.status === 200) {
      const info = extractAccountFromPage(page.text());
      if (info.biz && !biz) biz = info.biz;
      if (info.ghid) result.ghid = info.ghid;
      if (info.nickname) result.nickname = info.nickname;
    } else {
      warnings.push(`文章页返回 HTTP ${page.status}`);
    }
  } catch (error) {
    warnings.push(`文章页读取失败：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!biz) {
    return {
      ok: false,
      error: "这个链接里没有公众号标识（__biz）。请在微信里打开文章后选「复制链接」得到长链，"
        + "或在浏览器里打开文章后复制地址栏地址" + (warnings.length ? `；另外${warnings.join("、")}` : ""),
      ...(result.ghid ? { ghid: result.ghid } : {}),
      ...(result.nickname ? { nickname: result.nickname } : {}),
    };
  }
  result.biz = biz;
  try {
    result.bookId = bookIdFromBiz(biz);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  // Cookie 已配置时用 cover 校验一次，确认 bookId 指向的就是这个号。
  const cookie = runtimeEnv("WEREAD_COOKIE") ?? null;
  if (cookie) {
    try {
      const cover = await new WereadClient(cookie).cover(result.bookId);
      result.latestTitle = cover.title;
    } catch (error) {
      warnings.push(`微信读书校验未通过：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (warnings.length) (result as { warnings?: string[] }).warnings = warnings;
  return result;
}
