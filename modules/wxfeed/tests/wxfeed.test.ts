// wxfeed 模块：bookId/链接解析的换算、文章页正文提取、微信读书客户端（连本地假服务）和
// 单个公众号信源的采集入库（判重、无正文入库、认证错误不重试）。
import "../../../tests/setup.ts";
import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import { config } from "@aihot/backend/config";
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { bookIdFromBiz, articleUrlFromReviewId, digitsFromBiz } from "../lib/book-id.ts";
import { extractAccountFromPage, parseBizFromUrl } from "../lib/link.ts";
import { WereadClient, WereadError, extractArticleBody, extractPublishTime, extractOriginalLink, MP_ARTICLE_HOSTS } from "../lib/weread.ts";
import { collectWxfeedSource } from "../lib/collect.ts";
import { resolveWxAccount } from "../lib/resolve.ts";

const BIZ = "MjM5MjUwNjk2NQ=="; // 致同：与线上 wxfeed 的 MP_WXS_2392506965 一致
const BIZ_SHARE = Buffer.from("2392506999").toString("base64"); // 分享变体测试用的另一个 bookId
const TOKEN = "VDd4wUhajGsfpYZm0rJGDg";
const SHARE_TOKEN = "SHv9TkEn";
const REVIEW_ID = `MP_WXS_2392506965_${TOKEN}`;
const CREATE_TIME = 1798700400; // 秒级 Unix 时间戳（2026-12-31 07:00 UTC）

test("biz 解码成 bookId，reviewId 还原成原文短链", () => {
  assert.equal(digitsFromBiz(BIZ), "2392506965");
  assert.equal(bookIdFromBiz(BIZ), "MP_WXS_2392506965");
  // 容忍缺 padding 的 base64。
  assert.equal(bookIdFromBiz("MjM5MjUwNjk2NQ"), "MP_WXS_2392506965");
  assert.throws(() => bookIdFromBiz("aGVsbG8="), /数字/); // 非数字解码结果不可信
  assert.throws(() => bookIdFromBiz("  "), /biz 为空/);
  assert.equal(articleUrlFromReviewId(REVIEW_ID), `https://mp.weixin.qq.com/s/${TOKEN}`);
  // 微信读书把 token 里的 _ 写成 ~。
  assert.equal(articleUrlFromReviewId("MP_WXS_2392506965_VDd4wUhajGsfpYZm0r~JGDg"), `https://mp.weixin.qq.com/s/VDd4wUhajGsfpYZm0r_JGDg`);
  assert.throws(() => articleUrlFromReviewId("MP_WXS_2392506965"), /token/);
});

test("链接与页面 HTML 里识别公众号", () => {
  assert.equal(parseBizFromUrl(`https://mp.weixin.qq.com/s?__biz=${BIZ}&mid=1&idx=1&sn=abc`), BIZ);
  assert.equal(parseBizFromUrl(`https://mp.weixin.qq.com/s/${TOKEN}`), null);
  // 短链页面实测形态：cgi 数据里有 ghid 与昵称，biz 是空串（视为缺失）。
  const page = `var appid = 'wx1'; window.biz = ''; cgi_data._resp = { ret: '0', user_name: 'gh_c36ec4153a30', nick_name: '致同', title: '新年献词' };`;
  assert.deepEqual(extractAccountFromPage(page), { ghid: "gh_c36ec4153a30", nickname: "致同" });
  // 另一页面形态：var biz = "..."（wx-kit 2026-08 实测存在）。
  const withBiz = `var biz = "MzYzNDg1MDcyNQ=="; var mid = "2247486019"; var idx = "1"; user_name: 'gh_c36ec4153a30'`;
  assert.deepEqual(extractAccountFromPage(withBiz), { biz: "MzYzNDg1MDcyNQ==", ghid: "gh_c36ec4153a30" });
  // 页面上其他同名变量（非 base64 数字）不当作 biz。
  assert.deepEqual(extractAccountFromPage(`var biz = "not-base64!!"`), {});
});

test("正文容器按 div 配对提取，不被嵌套 div 截断；缺失时回退 rich_media_content", () => {
  const nested = `<html><body><div class="rich_media_area_primary"><div id="js_content"><div><p>第一段。</p><div><p>嵌套段落。</p></div></div><p>结尾一句。</p></div><script>var a = "</div>";</script></body></html>`;
  const block = extractArticleBody(nested);
  assert.ok(block, "应提取出 js_content");
  assert.ok(block.includes("嵌套段落。"), "嵌套 div 不能截断");
  assert.ok(block.includes("结尾一句。"), "外层 div 闭合前的内容要保留");
  assert.ok(!block.includes("var a"), "script 不在正文块里");
  // 缺 js_content 时回退 rich_media_content；两者都没有时返回 null。
  assert.ok(extractArticleBody(`<div class="rich_media_content"><p>旧形态正文。</p></div>`)!.includes("旧形态正文。"));
  assert.equal(extractArticleBody(`<html><body><p>没有正文容器。</p></body></html>`), null);
  // 发布时间：标准页的 createTime（北京时间原文），分享变体页的 window.ct（秒级时间戳转 ISO）。
  assert.equal(extractPublishTime(`var createTime = '2026-12-30 11:33'`), "2026-12-30 11:33");
  assert.equal(extractPublishTime(`window.ct = '1798700400' || ''`), new Date(1798700400 * 1000).toISOString());
  assert.equal(extractPublishTime(`<p>没有时间。</p>`), null);
  // 原文链接：content_url 里的 \x26amp; 转义要还原；只跟微信域名的链接。
  assert.equal(
    extractOriginalLink(`content_url: 'http://mp.weixin.qq.com/s?__biz=MzA=\\x26amp;mid=1\\x26amp;sn=a'`),
    "http://mp.weixin.qq.com/s?__biz=MzA=&mid=1&sn=a",
  );
  assert.equal(extractOriginalLink(`content_url: 'https://example.com/s/abc'`), null);
  assert.equal(extractOriginalLink(`<p>没有链接。</p>`), null);
});

let server: http.Server;
let serverBase = "";
let contentRequests = 0;
let coverRequests = 0;

before(async () => {
  config.allowPrivateNetworkFetch = true;
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/api/mp/cover") {
      coverRequests += 1;
      res.setHeader("set-cookie", "wr_skey=NEWKEY; Path=/");
      res.setHeader("content-type", "application/json");
      if (url.searchParams.get("bookId") === "MP_WXS_2041") {
        return res.end(JSON.stringify({ errcode: -2041, errmsg: "risk" }));
      }
      if (url.searchParams.get("bookId") === `MP_WXS_${Buffer.from(BIZ_SHARE, "base64").toString()}`) {
        return res.end(JSON.stringify({
          bookId: url.searchParams.get("bookId"),
          cover: { reviewId: `MP_WXS_2392506999_${SHARE_TOKEN}`, title: "分享文章", cover: `https://cdn.example.com/${SHARE_TOKEN}.jpg` },
        }));
      }
      return res.end(JSON.stringify({
        bookId: url.searchParams.get("bookId"),
        cover: { reviewId: REVIEW_ID, title: "新年献词", cover: `https://cdn.example.com/${TOKEN}.jpg`, createTime: CREATE_TIME },
      }));
    }
    if (url.pathname === "/web/mp/content") {
      contentRequests += 1;
      res.setHeader("content-type", "text/html");
      if (url.searchParams.get("reviewId")?.endsWith(`_${SHARE_TOKEN}`)) {
        // 分享变体页：没有 js_content，正文由前端加载；window.ct 有发布时间，content_url 指回原文标准页。
        const share = `<html><body><div id="js_article" class="share_content_page"><div id="js_base_container"></div></div>` +
          `<script>window.ct = '${CREATE_TIME}' || ''; content_url: 'http://${req.headers.host}/s/${SHARE_TOKEN}?sn=abc\\x26amp;scene=329';</script></body></html>`;
        return res.end(share);
      }
      return res.end(`<html><body>var createTime = '2026-12-31 15:00'<div id="js_content"><div><p>第一段。</p><div><p>嵌套段落。</p></div></div><p>结尾一句。</p></div></body></html>`);
    }
    if (url.pathname === `/s/${SHARE_TOKEN}`) {
      // 原文标准页（content_url 回退的落点）：有自己的 createTime，比分享页的 window.ct 更准。
      res.setHeader("content-type", "text/html");
      return res.end(`<html><body>var createTime = '2026-12-31 16:00'<div id="js_content"><div><p>原文标准页正文。</p><div><p>嵌套段落。</p></div></div></div></body></html>`);
    }
    res.statusCode = 404;
    res.end("not found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  serverBase = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
  server.close();
  await stopBoss();
  await closeDb();
});

const SOURCE_ID = `test-wxfeed-${Math.random().toString(36).slice(2, 10)}`;

async function insertSource(): Promise<void> {
  await sql`
    INSERT INTO sources (id, name, kind, config, tier, participation_mode, enabled, health)
    VALUES (${SOURCE_ID}, '致同', 'mp_account', ${sql.json({ biz: BIZ, nickname: "致同" })}, 'T1_5', 'editorial', true, 'ok')`;
}

async function deleteSource(): Promise<void> {
  await sql`DELETE FROM articles WHERE source_id = ${SOURCE_ID}`;
  await sql`DELETE FROM sources WHERE id = ${SOURCE_ID}`;
}

test("采集入库：标题、原文链接、发布时间、正文和封面都进来，cookie 随响应滚动", async () => {
  await insertSource();
  try {
    config.allowPrivateNetworkFetch = true;
    process.env.WEREAD_COOKIE = "wr_vid=123; wr_skey=OLDKEY; wr_rt=abc";
    const client = new WereadClient(process.env.WEREAD_COOKIE, serverBase);
    const result = await collectWxfeedSource(
      { id: SOURCE_ID, name: "致同", participation_mode: "editorial", config: { biz: BIZ, nickname: "致同" } },
      client,
    );
    assert.equal(result.created, true);
    assert.ok(client.cookie.includes("wr_skey=NEWKEY"), "Set-Cookie 要合并进 jar");
    const [row] = await sql<{ url: string; title: string; via: string | null; body_html: string | null; excerpt: string | null; published_at: Date | null; author: string | null }[]>`
      SELECT url, title, (SELECT via FROM article_discoveries d WHERE d.article_id = a.id LIMIT 1) AS via, body_html, excerpt, published_at, author
      FROM articles a WHERE source_id = ${SOURCE_ID}`;
    assert.ok(row, "文章要入库");
    assert.equal(row!.url, `https://mp.weixin.qq.com/s/${TOKEN}`);
    assert.equal(row!.title, "新年献词");
    assert.equal(row!.via, "wxfeed");
    assert.equal(row!.author, "致同");
    assert.ok(row!.body_html?.includes("嵌套段落。"), "正文清洗后入库");
    assert.ok(row!.excerpt?.includes("第一段。"), "摘要取自正文");
    assert.ok(row!.published_at, "页面 createTime 转成发布时间");
    assert.equal(row!.published_at!.getTime(), new Date("2026-12-31T15:00:00+08:00").getTime());

    // 已入库且正文完好的条目不再发正文请求，判重命中直接跳过。
    const before = contentRequests;
    const second = await collectWxfeedSource(
      { id: SOURCE_ID, name: "致同", participation_mode: "editorial", config: { biz: BIZ, nickname: "致同" } },
      client,
    );
    assert.equal(second.created, false);
    assert.equal(second.note, "无更新");
    assert.equal(contentRequests, before, "已入库条目不重复请求正文");
  } finally {
    await deleteSource();
    delete process.env.WEREAD_COOKIE;
  }
});

test("正文上次没抓到的条目下一轮补抓：正文回来后修订入库并重新进入处理", async () => {
  await insertSource();
  try {
    config.allowPrivateNetworkFetch = true;
    process.env.WEREAD_COOKIE = "wr_vid=123; wr_skey=OLDKEY; wr_rt=abc";
    const client = new WereadClient(process.env.WEREAD_COOKIE, serverBase);
    const source = { id: SOURCE_ID, name: "致同", participation_mode: "editorial" as const, config: { biz: BIZ, nickname: "致同" } };
    assert.equal((await collectWxfeedSource(source, client)).created, true);
    // 模拟上一次采集只入库了标题、正文抓取失败留下的状态。
    await sql`UPDATE articles SET body_status = 'pending', body_html = null, body_text = null, excerpt = null, published_at = null, published_at_claim = null, publication_time = null WHERE source_id = ${SOURCE_ID}`;
    const before = contentRequests;
    const retried = await collectWxfeedSource(source, client);
    assert.equal(retried.created, false);
    assert.match(retried.note, /补抓正文/);
    assert.equal(contentRequests, before + 1, "pending 的条目要补抓正文");
    const [row] = await sql<{ body_status: string; body_text: string | null; published_at: Date | null }[]>`
      SELECT body_status, body_text, published_at FROM articles WHERE source_id = ${SOURCE_ID}`;
    assert.equal(row!.body_status, "ok");
    assert.ok(row!.body_text?.includes("嵌套段落。"), "补抓的正文入库");
    assert.ok(row!.published_at, "补抓时同时补记发布时间");

    // 正文和发布时间都拿不到新的（假服务失败形态之外，这里不构造），下一轮不再无限重试：
    // 正文已 ok 的条目回到"无更新"。
    const after = await collectWxfeedSource(source, client);
    assert.equal(after.note, "无更新");
    assert.equal(contentRequests, before + 1);
  } finally {
    await deleteSource();
    delete process.env.WEREAD_COOKIE;
  }
});

test("分享变体页没有正文时，跟 content_url 直抓原文标准页；发布时间取标准页的 createTime", async () => {
  const sourceId = `test-wxfeed-share-${Math.random().toString(36).slice(2, 10)}`;
  const savedHosts = new Set(MP_ARTICLE_HOSTS);
  MP_ARTICLE_HOSTS.add("127.0.0.1"); // 测试里 content_url 指向本地假服务
  try {
    await sql`
      INSERT INTO sources (id, name, kind, config, tier, participation_mode, enabled, health)
      VALUES (${sourceId}, '分享公众号', 'mp_account', ${sql.json({ biz: BIZ_SHARE, nickname: "分享公众号" })}, 'T1_5', 'editorial', true, 'ok')`;
    config.allowPrivateNetworkFetch = true;
    process.env.WEREAD_COOKIE = "wr_vid=123; wr_skey=OLDKEY; wr_rt=abc";
    const client = new WereadClient(process.env.WEREAD_COOKIE, serverBase);
    const result = await collectWxfeedSource(
      { id: sourceId, name: "分享公众号", participation_mode: "editorial", config: { biz: BIZ_SHARE, nickname: "分享公众号" } },
      client,
    );
    assert.equal(result.created, true);
    const [row] = await sql<{ url: string; body_status: string; body_text: string | null; published_at: Date | null }[]>`
      SELECT url, body_status, body_text, published_at FROM articles WHERE source_id = ${sourceId}`;
    assert.ok(row, "文章要入库");
    assert.equal(row!.url, `https://mp.weixin.qq.com/s/${SHARE_TOKEN}`);
    assert.equal(row!.body_status, "ok");
    assert.ok(row!.body_text?.includes("原文标准页正文。"), "正文来自 content_url 指向的标准页");
    assert.equal(row!.published_at!.getTime(), new Date("2026-12-31T16:00:00+08:00").getTime(), "发布时间取标准页 createTime，不是分享页 window.ct");
  } finally {
    MP_ARTICLE_HOSTS.clear();
    for (const host of savedHosts) MP_ARTICLE_HOSTS.add(host);
    await sql`DELETE FROM articles WHERE source_id = ${sourceId}`;
    await sql`DELETE FROM sources WHERE id = ${sourceId}`;
    delete process.env.WEREAD_COOKIE;
  }
});

test("认证/风控错误码原样抛出且标记为凭据问题，不重试", async () => {
  await assert.rejects(
    new WereadClient("wr_vid=1; wr_skey=x", serverBase).cover("MP_WXS_2041"),
    (error: unknown) => error instanceof WereadError && error.code === -2041 && error.auth,
  );
});

test("resolveWxAccount 拒绝非公众号文章链接，不发任何请求", async () => {
  assert.equal((await resolveWxAccount("https://example.com/post/1")).ok, false);
  assert.match((await resolveWxAccount("not a url")).error ?? "", /mp.weixin.qq.com/);
});
