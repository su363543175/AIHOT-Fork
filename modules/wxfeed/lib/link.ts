// 从公众号文章链接与页面 HTML 里识别公众号。文章地址两种形态：
//   长链 https://mp.weixin.qq.com/s?__biz=MjM5...&mid=...&idx=...&sn=... —— query 里带 __biz，
//     读取统一走 backend lib/url.ts 的 wechatPost（守卫：公众号文章身份解码只在 lib/url.ts）
//   短链 https://mp.weixin.qq.com/s/<token> —— 页面脚本的 cgi 数据里有 user_name / nick_name；
//     部分页面形态还带 `var biz = "..."`（wx-kit 2026-08 实测存在），但实测短链页面也出现过
//     `window.biz = ''` 的空值形态，所以 biz 缺失不报错，由调用方决定是否要求改用长链。

import { wechatPost } from "@aihot/backend/lib/url";

export interface WxAccountInfo {
  biz?: string;
  /** 公众号原始 ID（gh_ 开头）。 */
  ghid?: string;
  nickname?: string;
}

/** 长链里的 `__biz`；短链或缺失时返回 null。 */
export function parseBizFromUrl(url: string): string | null {
  return wechatPost(url)?.biz ?? null;
}

/** 从文章页静态 HTML 里提取公众号标识；拿不到的字段缺省。 */
export function extractAccountFromPage(html: string): WxAccountInfo {
  const out: WxAccountInfo = {};
  // 空串形态（window.biz = ''）真实存在，一律视为缺失。
  const biz = /var\s+biz\s*=\s*"([A-Za-z0-9+/=]+)"/.exec(html)?.[1]
    ?? /window\.biz\s*=\s*'([A-Za-z0-9+/=]+)'/.exec(html)?.[1];
  if (biz) {
    try {
      // 必须能解码成数字才是可信的 biz；页面上别的同名变量不当数。
      if (/^\d+$/.test(Buffer.from(biz, "base64").toString("utf-8").trim())) out.biz = biz;
    } catch {
      // 不是有效 base64：忽略。
    }
  }
  const ghid = /user_name['"]?\s*[:=]\s*'(gh_[A-Za-z0-9_-]+)'/.exec(html)?.[1];
  if (ghid) out.ghid = ghid;
  const nickname = /nick_?name['"]?\s*[:=]\s*'([^']{1,100})'/.exec(html)?.[1];
  if (nickname) out.nickname = nickname;
  return out;
}
