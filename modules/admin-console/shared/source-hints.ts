// Curated descriptions and example configs per source kind for the admin's JSON editor. The backend
// still validates every key against sources/config-keys.ts; these only guide the editor.
export interface KindHint {
  label: string;
  description: string;
  example: Record<string, unknown>;
  notes: string[];
}

export const SOURCE_KIND_HINTS: Record<string, KindHint> = {
  rss: {
    label: "RSS 订阅",
    description: "订阅源提供的 RSS / Atom / JSON Feed 地址。",
    example: { feedUrl: "https://example.com/feed.xml" },
    notes: [
      "feedUrl：订阅地址，必填。",
      "publishedAfter：只收录这个时间（UTC，如 2026-01-01T00:00:00Z）之后的条目。",
      "detail：需要抓原文页时填 { maxFetches, publishedAtSelector, publishedAtRegex, titleSelector } 等字段。",
      "allowCategories / denyCategories：按 RSS 分类过滤。",
    ],
  },
  web_list: {
    label: "网页列表",
    description: "从一个网页列表里按选择器提取文章链接与标题。",
    example: { url: "https://example.com/news", itemSelector: "article", linkSelector: "a", titleSelector: "h2" },
    notes: [
      "url：列表地址，必填；相对链接由 baseUrl 补全。",
      "itemSelector / linkSelector / titleSelector：列表页的条目、链接、标题选择器。",
      "publishedAtSelector / publishedAtRegex / publishedAtUtcOffset：列表页发布时间解析。",
      "parseMode：html、markdown 等列表解析方式；detail 配置与 RSS 相同。",
    ],
  },
  json_list: {
    label: "JSON 列表",
    description: "调用 JSON 接口，按路径提取条目字段。",
    example: { url: "https://example.com/api/news", itemsPath: "data.items", titlePaths: ["title"], urlTemplate: "https://example.com/posts/{id}" },
    notes: [
      "url：接口地址，必填；itemsPath / itemsObjectValues 定位条目数组。",
      "titlePaths / summaryPaths / authorPaths / publishedAtPath：按字段路径提取。",
      "urlTemplate / urlTemplateFallback：文章地址模板，{字段} 会被替换。",
      "headers：请求头；需要 token 的接口可在这里配置（敏感值会脱敏显示）。",
    ],
  },
  x_search: {
    label: "X（推特）搜索",
    description: "按搜索条件读取 X 帖子，使用 SocialData（付费，需配置 API Key）。",
    example: { query: "from:example min_faves:100" },
    notes: [
      "query：X 搜索语句，必填；searchType 可选 Latest / Top。",
      "xUserId：可选，指定账号的数字 ID。",
      "抓取会消耗 SocialData 配额，受预算熔断限制。",
    ],
  },
  mp_account: {
    label: "微信公众号",
    description: "跟踪一个公众号。粘贴该号任意一篇文章链接点「解析」自动填入标识；站内采集走 wxfeed 模块（微信读书通道），定时取最新文章。",
    example: { biz: "MjM5MjUwNjk2NQ==", nickname: "公众号名称" },
    notes: [
      "推荐直接用上方的文章链接解析，biz / ghid / nickname 会自动填入；也可手动填。",
      "biz：公众号 __biz（base64），站内采集用它与微信读书 bookId 互换；ghid 是原始 ID（gh_ 开头），nickname 昵称。",
      "采集需要后台「环境配置」里的微信读书 Cookie，并打开 WXFEED_COLLECT_ENABLED；只采最新文章，历史文章无法回补。",
      "外部脚本也可以继续用 /api/ingest/items 推送这个信源；「立即抓取」由 wxfeed 模块执行。",
    ],
  },
  external: {
    label: "外部推送",
    description: "由外部脚本通过 /api/ingest/items 推送内容，没有采集配置。",
    example: {},
    notes: ["只需填写基础信息；推送需要 INGEST_TOKEN。"],
  },
};

export const KIND_LABEL: Record<string, string> = Object.fromEntries(Object.entries(SOURCE_KIND_HINTS).map(([k, v]) => [k, v.label]));
