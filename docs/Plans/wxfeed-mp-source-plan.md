# 微信公众号信源站内采集（wxfeed 模块）规划

- 日期：2026-12-31
- 状态：已实施（阶段 0–3 全部落地；与计划的三处偏差见文末）
- 相关文档：[信源](../sources.md)、[模块](../architecture.md#模块)、[部署](../deploy.md)

## 1. 需求与最终口径

在后台配置微信公众号信源时，只需粘贴该号**任意一篇文章的链接**；保存时解析出公众号信息（`__biz` → `MP_WXS_*` bookId、昵称），创建 `mp_account` 信源；之后由站内采集器**定期采集**该号最新文章，走与普通采集相同的判重、精选和归组。已确认的约束：

1. **采集通道用微信读书 Web 接口**：`GET https://weread.qq.com/api/mp/cover?bookId=MP_WXS_<base64decode(biz)>` 取最新一篇，凭据为微信读书网页版登录 Cookie。不调用公众平台后台接口，不接第三方付费服务。
2. **只采最新一篇，不做历史回补**：微信读书文章列表接口（`web/mp/articles`）已被服务端按账号封禁（恒返回 `-2041`），cover 每次只返回最新一篇，轮询间隔即漏采窗口。这个限制是通道固有的，接受。
3. **带全文**：新文章入库时调 `GET https://weread.qq.com/web/mp/content?reviewId=<reviewId>` 提取 `#js_content`，经现有 `content/sanitize.ts` 清洗后作为正文（`bodyHtml`/`bodyText`/`excerpt`）入库，封面图带进 `media`。站内与全文 RSS 的**展示**仍由信源 `site_fulltext` / `syndicate_fulltext` 控制，默认关闭——采集存正文不等于展示正文，打开仍要求来源明确允许。正文请求失败的文章以无正文入库（条目仍可点原文链接），同一条目不重复请求。
4. **配置形态**：`mp_account` 信源 `config` 存 `biz`、`nickname`（可选 `ghid`），不存派生的 bookId（纯 base64 运算，采集时现算）。
5. **凭据**：微信读书 Cookie 存后台运行时配置（admin-console 已有 runtime_config 机制），**管理页保存值优先于环境变量 `WEREAD_COOKIE`**；两处都未配置时模块不采集。
6. **安全阀**：`WXFEED_COLLECT_ENABLED` 默认 `false`，开发与测试环境保持关闭；未开启或未配置 Cookie 时，模块不发出任何外部请求。

非目标：

- 不做按公众号名称搜索（微信读书无名称搜索接口，公众平台 `searchbiz` 需要额外后台凭据，本次不做）。
- 不做历史文章回补、阅读量/粉丝数等数据。
- 不改变外部工具经 `POST /api/ingest/items` 推送 `mp_account` 的既有方式（两种方式并存）。
- 不引入 we-mp-rss 等现成采集工具（其原仓库有挖矿后门与 CVE 记录，且我们要的功能很小）。

## 2. 现状

| 项目 | 现状 | 本次调整 |
|---|---|---|
| `mp_account` 信源 | 已存在（`packages/backend/src/admin/sources.ts`，config 键 `wxid`/`ghid`/`biz`/`nickname` 见 `sources/config-keys.ts`），worker 不调度它（`admin/runs.ts` 排除），依赖外部工具推送 | 增加站内采集通道：粘贴文章链接解析创建 + 模块定时采集 |
| 外部推送 | `apps/api/src/routes/ingest.ts` 接收条目，底层统一走 `content/materials.ts` 的 `upsertMaterial`（判重、旧文不刷屏、精选前的统一入口），它支持 `excerpt`/`bodyHtml`/`bodyText`/`media` | 模块采集直接调 `upsertMaterial`（`via: "wxfeed"`），与 ingest、引擎采集共用同一入库与判重规则；全文与封面在入库时带上 |
| 后台信源表单 | `modules/admin-console/web/source.tsx`，`mp_account` 需手填 `ghid`/`nickname` | 新增"文章链接"输入与"解析"按钮，保存前填充 `biz`/`nickname` |
| 运行时配置 | admin-console `env.tsx` / runtime_config 表 | 新增"微信读书 Cookie"配置项 |
| 模块插口 | `packages/backend/src/modules.ts` 提供 `schedules`（cron，job_runs 记录）、`http`、`sourceKinds.fetchNow`、`followUps` 等 | 全部复用现有插口，不改框架代码 |

## 3. 详细设计

### 3.1 新模块 `modules/wxfeed`（`@aihot/wxfeed`）

按 `docs/architecture.md` 的模块约定落地：`module.ts`、`server.ts`、`web.tsx`（如需）、`tests/`，在 `site/modules/` 三份清单和 `site/package.json` 注册，Dockerfile 补一行 COPY。框架代码零改动——`config-keys.ts` 的 `unsupportedConfig` 已支持模块扩展配置键，`mp_account` 的键也齐了。

### 3.2 公众号解析（`server.ts` 的 `http` 插口）

`POST /api/modules/wxfeed/resolve`（仅管理员，admin-console 前端调用），入参 `{ url }`：

1. **长链**（`mp.weixin.qq.com/s?__biz=...&mid=...`）：直接取 `__biz` 参数。
2. **短链**（`mp.weixin.qq.com/s/<token>`）：GET 一次（浏览器 UA，跟随重定向），从 HTML 提取 `var biz = "..."`、`var nickname = "..."`、`var user_name = "gh_..."`。解析失败（验证码页、文章删除）返回明确错误，表单允许回退手填 `biz`。
3. **派生**：`bookId = "MP_WXS_" + base64decode(biz)`（biz 是 Base64，解码结果为数字，如 `MjM5MjUwNjk2NQ==` → `MP_WXS_2392506965`）。
4. **可选校验**：Cookie 已配置时调一次 cover，确认 bookId 有效并回显该号最新文章标题，让管理员确认解析对了号。

返回 `{ biz, bookId, nickname, ghid?, latestTitle? }`，不落库；落库仍走现有 `createSource`/`updateSource`（kind=`mp_account`）。

### 3.3 定期采集（`server.ts` 的 `schedules` 插口）

- cron 建议每 20 分钟一轮（实现时与微信读书风控权衡后可调到 15–30 分钟，写进 deploy 文档）。每轮：
  1. 读所有 `enabled` 且 `kind='mp_account'` 且 `config.biz` 非空的信源（`COLLECT_ENABLED` 与 `WXFEED_COLLECT_ENABLED` 都为 true 才执行）。
  2. 逐号请求 cover，信源之间间隔 ≥2 秒。
  3. 每条结果组装条目：`url = https://mp.weixin.qq.com/s/<reviewId 末段 token（`~` 还原为 `_`）>`；`publishedAt` 取 cover 响应的时间字段（字段名见 3.6 验证），缺时间时不填（按既有规则等读到日期再公开）。
  4. **新条目**（URL 判重由 `upsertMaterial` 完成，本地不存去重状态）先取全文：`GET /web/mp/content?reviewId=`，提取 `#js_content`，过 `content/sanitize.ts` 清洗（图片沿用现有图片代理与安全规则），连同封面一起调 `upsertMaterial({ sourceId, url, title, publishedAt, bodyHtml, bodyText, excerpt, media, bodyStatus, via: "wxfeed" })`，入库后 `queueProcessing` 进入与普通采集相同的后续流程；正文请求失败按 `bodyStatus: "pending"` 入库，同一条目后续轮次不再重试。全文请求与信源轮询之间保持 ≥2 秒间隔。
  5. 已存在条目的 cover 结果直接跳过（URL 判重命中），不发起任何请求。
- `sourceKinds.mp_account.fetchNow`：接管后台"立即抓取"，对单信源即时执行上述第 2–4 步，返回结果记审计。
- 错误处理：`-2010`/`-2012`/`-2041` 视为认证或风控错误，本轮中断该信源、不重试，把最近错误与时间写入信源状态（settings），并通过 `followUps`/现有告警链路通知（配置了飞书告警时进信源周报同类通道）。
- Cookie 轮换：用带 cookie jar 的请求实现，成功响应的 `Set-Cookie` 写回当前生效的凭据处——生效值来自管理页时写回 runtime_config，来自环境变量时只保内存 jar（环境变量不可写），避免 `wr_skey` 滚动后旧值 401。

### 3.4 后台 UI（改 `modules/admin-console`）

- `web/source.tsx`：`mp_account` 表单顶部加"公众号文章链接"输入 + "解析"按钮，解析结果填充 `biz`/`nickname`/`ghid` 字段（均可手改覆盖）；显示派生的 bookId 供核对。
- `web/env.tsx`（或信源设置区）：新增"微信读书 Cookie"项，掩码显示，保存到 runtime_config，**优先于环境变量**；附获取步骤说明（浏览器登录 weread.qq.com → Network 面板复制 `/api/mp/cover` 请求的完整 Cookie）与失效处理说明。
- 信源列表/详情：`mp_account` 显示最近采集时间与最近错误（`-2012` 等给出"Cookie 失效，请重新配置"提示）。

### 3.5 配置与文档

- `.env.example` 增加 `WXFEED_COLLECT_ENABLED=false`（注释说明默认关闭、与 `COLLECT_ENABLED` 叠加生效）和可选 `WEREAD_COOKIE=`（不提交真实值）。
- `docs/sources.md` 的 `mp_account` 节改写为两种采集方式：A 站内 wxfeed 模块（粘贴链接创建、定时采集、需配置 Cookie 与开关）、B 外部工具推送（原方式，不变）。
- `docs/deploy.md` 增加运维说明：Cookie 获取与失效处理（`-2012`/`-2041`）、频率与漏采窗口的取舍、封号风险（建议小号、不对外提供采集服务）。

### 3.6 开发期需一次真实验证的点

以下三点在开发机上用真实凭据验证一次，结果固化为测试 fixture（CI 与测试一律连本地假服务，不访问外部服务）：

1. cover 响应的实际字段名（reviewId、标题、封面、发布时间各叫什么）。
2. `/web/mp/content` 返回的 HTML 形态：`#js_content` 提取、清洗后正文的完整性（正文、配图地址是否可用），以及单次响应规模。
3. 短链 `mp.weixin.qq.com/s/<token>` 无 Cookie GET 时返回的页面形态与 `var biz` 可提取性。
4. Cookie jar 回写后再次请求是否维持登录态。

## 4. 实施步骤

1. **阶段 0（验证）**：完成 3.6 的三项验证，产出 fixture 与字段名结论。
2. **阶段 1（后端）**：模块骨架（module.ts/server.ts/package.json、site 三份清单、Dockerfile）；resolve 接口；采集 schedule + ingest 入库复用 + fetchNow 接管 + 开关与 Cookie 读取；假服务测试。
3. **阶段 2（后台）**：admin-console 表单解析、Cookie 配置项、状态与告警展示。
4. **阶段 3（收尾）**：`.env.example`、docs/sources.md、docs/deploy.md；跑全量检查：
   ```bash
   npm run typecheck
   DATABASE_URL=postgres://127.0.0.1:5432/news_hot_test npm test
   npm run build -w @aihot/web && npm run test:web
   node scripts/smoke.ts --base http://localhost:3000
   ```

## 5. 涉及文件

| 位置 | 改动 |
|---|---|
| `modules/wxfeed/` | 新模块：module.ts、server.ts、resolve/cover/ingest 逻辑、tests |
| `modules/admin-console/web/source.tsx` | mp_account 表单加链接解析 |
| `modules/admin-console/web/env.tsx` | 微信读书 Cookie 配置项 |
| `modules/admin-console/shared/` | resolve 接口契约（如需共享类型） |
| `site/modules/`、`site/package.json` | 注册模块 |
| `Dockerfile` | COPY 一行 |
| `.env.example` | `WXFEED_COLLECT_ENABLED`、`WEREAD_COOKIE` |
| `docs/sources.md`、`docs/deploy.md` | 两种采集方式说明、运维说明 |

不改动 `apps/`、`packages/` 框架代码与 `database/migrations/`（不新增表；采集状态存 settings）。

## 7. 实施结果与偏差

按计划落地：`modules/wxfeed`（采集 schedule + fetchNow 接管 + 解析接口）、admin-console 的解析表单、`WXFEED_COLLECT_ENABLED` / `WEREAD_COOKIE` 两个运行期配置、`.env.example` 与 docs/sources.md、deploy.md。实施中的架构调整（守卫测试要求）：解析接口放在 wxfeed 模块自己的 `http` 插口（`POST /api/modules/wxfeed/resolve`，用框架 `adminPagePrincipal` 鉴权），模块之间不互相导入；链接里的 `__biz` 读取统一走 backend `lib/url.ts` 的 `wechatPost`；`bookId` 纯换算放在 `lib/`（`shared/` 只放浏览器端代码）。全量测试与 typecheck 通过。三处偏差：

1. **Cookie 轮换只保存在进程内存**，不写回 runtime_config：直接写库要复用加密与历史版本机制（其他进程靠 `admin_console_env_history` 的 max(id) 感知变更），侵入性大；进程内 jar 在 worker 存活期内持续有效，进程重启或失效后在管理页重新保存即可（与 we-mp-rss 的处理一致）。
2. **短链解析拿不到 biz**（实测 2026-12-31：文章页 `window.biz = ''`，只有 `user_name`/`nick_name`；wx-kit 记录的 `var biz = "..."` 形态在部分页面存在，代码里保留探测）：解析不出时明确提示改用长链；ghid 与昵称两种链接形态都能拿到并回填。
3. **cover 响应字段名未用真实 Cookie 验证**（阶段 0 无可用凭据），代码对 reviewId/标题/封面/时间字段做宽松递归提取，测试用本地假服务固定形态；首次真实采集时如字段名不同，只需调整 `lib/weread.ts` 的取值键。

上线后实测补两处（2027-01-01，线上首个信源）：

4. **发布时间从文章页补齐**：cover 常不带 createTime，而缺发布时间的条目会按存档稿处理（不进公开列表）。采集正文时同时提取页面里的 `var createTime`（分享变体页退而取 `window.ct` 秒级时间戳），存成发布时间；正文上次没抓到的条目下一轮自动补抓并修订入库。
5. **分享变体页回退**：部分文章在 `/web/mp/content` 返回 `share_content_page`（正文由前端加载，页面里没有正文容器）。此时跟页面里 `content_url`（`__biz&mid&idx&sn&chksm` 的原文标准页地址，`\x26amp;` 转义要还原）直抓一次标准页取正文与时间；只跟 `mp.weixin.qq.com` 域名的链接，且这次请求不带微信读书 Cookie。

## 6. 风险与边界

- **漏采窗口**：cover 只返回最新一篇，轮询间隔内连发多篇只能收到最后一篇；公众号日更通常 1–2 篇，20 分钟轮询够用，文档写明局限。
- **风控与封号**：微信读书 2026-12-04 声明明确打击爬取；用小号、保持 ≥2 秒请求间隔、失效即停不重试。
- **全文开销**：正文接口单次响应较大且是风控重点，只对新文章拉一次，已入库条目不再请求；正文抓取失败不阻塞条目入库，站内展示由 `site_fulltext` 门控，不会因存了正文就自动公开全文。
- **文章删除/改版**：短链解析可能遇到验证码页，解析失败明确报错并支持手填 biz。
- **字段不确定性**：cover 字段名以阶段 0 验证为准，测试不钉死在线响应，只钉本地 fixture。
