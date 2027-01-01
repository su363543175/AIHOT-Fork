// 微信读书 bookId 与公众号 __biz 的换算：两者互为编码关系，bookId 形态是 `MP_WXS_<数字>`，
// 数字段就是 `__biz`（base64）解码出的公众号数字 ID：
//   MjM5MjUwNjk2NQ== ⇄ 2392506965 ⇄ MP_WXS_2392506965（致同，与线上 wxfeed 的 Feed ID 一致）
// 微信读书的 reviewId 是 `<bookId>_<原文token>`；token 里的 `_` 被微信读书写成 `~`，还原后
// 就是 mp.weixin.qq.com/s/<token> 的原文短链。
// 从链接里读 __biz 统一走 backend lib/url.ts 的 wechatPost（见 lib/link.ts）；这里只做纯换算。

/** base64 解码（容忍缺 padding），结果必须是纯数字（公众号数字 ID），否则抛错。 */
export function digitsFromBiz(biz: string): string {
  const raw = (biz ?? "").trim();
  if (!raw) throw new Error("biz 为空");
  let decoded: string;
  try {
    decoded = Buffer.from(raw, "base64").toString("utf-8").trim();
  } catch {
    throw new Error(`biz 不是有效 Base64: ${biz}`);
  }
  if (!/^\d+$/.test(decoded)) throw new Error(`biz 解码结果不是数字公众号 ID: ${decoded}`);
  return decoded;
}

/** 公众号 `__biz`（base64）→ 微信读书 bookId（`MP_WXS_<数字>`）。 */
export function bookIdFromBiz(biz: string): string {
  return `MP_WXS_${digitsFromBiz(biz)}`;
}

/** 微信读书 reviewId（`MP_WXS_<数字>_<原文token>`）→ 原文短链地址。 */
export function articleUrlFromReviewId(reviewId: string): string {
  const matched = /^MP_WXS_\d+_(.+)$/.exec((reviewId ?? "").trim());
  if (!matched?.[1]) throw new Error(`reviewId 形态不对（应为 MP_WXS_<数字>_<原文token>）: ${reviewId}`);
  const token = matched[1].replace(/~/g, "_");
  return `https://mp.weixin.qq.com/s/${token}`;
}
