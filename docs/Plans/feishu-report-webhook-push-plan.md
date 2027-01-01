# 飞书 Webhook 推送日报、周报、月报规划

- 日期：2026-12-31
- 状态：已实施（目的地、单卡推送、测试与部署文档已更新）
- 参考文档：[飞书自定义机器人使用指南](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot)

## 1. 需求与最终口径

日报、周报、月报生成并发布后，向飞书报告群发送一条通知消息，消息带对应报告的查看链接。已确认的约束：

1. **只使用飞书群自定义机器人 webhook**，不使用企业自建应用、`chat_id`、`tenant_access_token` 或 `im/v1/messages` 接口；不新增 `FEISHU_REPORT_CHAT_ID`，不需要 `FEISHU_APP_ID` / `FEISHU_APP_SECRET`。
2. **目的地只启用 `feishu-app-reports`**，且它的通道类型是 `feishu_webhook`。其他通知目的地（包括旧的 `feishu-reports`）保持关闭，不作为本次报告推送出口。
3. **Webhook 地址配置在 `.env` 的 `FEISHU_REPORT_WEBHOOK_URL`**，该配置项已在本地 `.env` 和 `.env.example` 中放开为独立一行，上线时填入真实地址。
4. **每期报告只发一条消息**：一类报告（日报/周报/月报）新生成一期就发一条精简卡片，不附带逐条新闻摘要和原文按钮，不按内容长度拆成多张卡。
5. **链接指向本期报告详情页**：
   - 日报：`${SITE_URL}/daily/<YYYY-MM-DD>`
   - 周报：`${SITE_URL}/weekly/<YYYY-Www>`
   - 月报：`${SITE_URL}/monthly/<YYYY-MM>`

非目标：

- 不创建飞书云文档、不上传文件，只发送卡片消息和站内报告链接。
- 不推送历史报告、后台补写的往期报告或同一期的后续修订。
- 不改变精选内容 webhook 推送、告警/反馈转发和公开页面的既有逻辑。
- 不实现请求签名校验（见第 4 节；如需签名校验必须另加 webhook 密钥配置和签名代码）。

## 2. 现状与本次调整

现有代码已经具备“报告 webhook 推送”的骨架，但与本次要求有两处不一致：

| 项目 | 现状 | 本次调整 |
|---|---|---|
| 报告目的地键 | `packages/backend/src/notify/deliver.ts` 中 `FEISHU_REPORT_TARGET = "feishu-reports"`，`ensureContentTargets()` 也只插入这个键 | 报告目的地收敛为 `feishu-app-reports`：`FEISHU_REPORT_TARGET = "feishu-app-reports"`，`ensureContentTargets()` 只初始化新键，默认关闭；`config_ref` 仍为 `FEISHU_REPORT_WEBHOOK_URL`，`purpose='content'`，`kind='feishu_webhook'` |
| 推送消息形态 | `packages/backend/src/notify/reports.ts` 的日报会列要闻、看点、快讯摘要和原文按钮，超长时拆成多张卡；周报/月报是导语加按钮 | 三类报告统一改为一张精简链接卡片，删除报告推送里的 `dailyCards()` 拆卡和逐条原文按钮逻辑，只保留本期报告标题、查看链接和主按钮 |
| 环境配置 | `.env.example` 中 `FEISHU_REPORT_WEBHOOK_URL` 为注释示例 | 本地 `.env` 与 `.env.example` 已增加独立配置行 `FEISHU_REPORT_WEBHOOK_URL=`；上线前填入真实 webhook 地址 |

可直接复用的现有能力：

- `packages/backend/src/notify/feishu.ts` 的 `postWebhook(url, card)` 已按自定义机器人格式发送 `{ msg_type: "interactive", card }`，解析飞书响应 `code` 并返回 `sent/failed/unknown`；同时已有 `webhookTurn` 串行节流（600ms 间隔）和 `feishuBusyUntil` 避开整点/半点高峰。
- `deliverContent()`、`resendDelivery()`、`resolveDelivery()`、`markStaleDeliveries()` 已提供 `(target_key, dedupe_key)` 唯一约束、`enabled_at` 防回补、并发抢占、超时恢复和人工补发。
- `loadReport()` 从公开读取层 `publication/` 读取报告，`dailyUrl()` / `periodUrl()` 生成基于 `SITE_URL` 的公开绝对链接，符合公开出口规则。
- `setTargetEnabled()` 负责目的地启停、刷新 `enabled_at` 和写审计；`ops.recover`、`ops.alerts`、`runsOverview()` 已自动覆盖所有目的地的 `failed/unknown` 投递。

## 3. 详细设计

### 3.1 目的地与配置

`notify_targets` 中目标行：

| 字段 | 值 |
|---|---|
| `key` | `feishu-app-reports` |
| `purpose` | `content` |
| `kind` | `feishu_webhook` |
| `enabled` | `false`（默认关闭，需在部署后单独启用） |
| `config_ref` | `FEISHU_REPORT_WEBHOOK_URL` |
| `note` | `飞书日报、周报、月报（自定义机器人）` |

环境变量：

| 变量 | 值/说明 |
|---|---|
| `FEISHU_REPORT_WEBHOOK_URL` | 飞书目标群自定义机器人的 Webhook 地址，格式为 `https://open.feishu.cn/open-apis/bot/v2/hook/<token>`，属于敏感地址，只放 `.env` / 凭据文件，不提交到仓库、不写进日志 |
| `FEISHU_CONTENT_PUSH_ENABLED` | 飞书群推送安全阀，必须精确为小写 `true` 才发送；`.env` 中先保持 `false`，上线启用时再改为 `true` 并重建 worker |
| `SITE_URL` | 报告链接使用的公开站点根地址；生产应为群成员可访问的 HTTPS 域名，不能是 `localhost` |
| `FEISHU_INTERNAL_ENABLED`、`FEISHU_APP_ID`、`FEISHU_APP_SECRET` | 报告推送不需要打开或配置，保持现状即可 |

说明：

- 复用现有 `config.feishuContentPushEnabled` 和 `credential("integrations", "FEISHU_REPORT_WEBHOOK_URL")`，不引入新的 `FEISHU_*_ENABLED` 安全阀。
- 打开 `FEISHU_CONTENT_PUSH_ENABLED=true` 也会影响其他已启用且配置完整的飞书 webhook 目的地。需求明确“只开启 `feishu-app-reports`”，因此部署时必须先检查并关闭 `feishu-reports`、`feishu-content-main`、`feishu-content-mirror` 等不需要的目的地。
- 不新增环境变量、不新增表或列、不需要数据库迁移。

### 3.2 旧目的地 `feishu-reports` 的处理

- 新代码只读写 `feishu-app-reports`；`FEISHU_REPORT_TARGET` 常量值改为 `feishu-app-reports`，`ensureContentTargets()` 不再插入 `feishu-reports`。
- 已有部署数据库中的旧 `feishu-reports` 行可能仍存在，且历史上可能已有 `deliveries` 记录引用它（外键约束）。为保留历史投递记录，不做删除旧行的迁移，也不改动旧历史数据；新代码不再读取或写入旧行，升级后不会再通过旧键发报告。
- 为避免运维查询误解，部署步骤中若发现旧 `feishu-reports` 处于启用状态，用 `setTargetEnabled("feishu-reports", false, ...)` 关闭；全新部署只会创建 `feishu-app-reports`。
- 旧日报拆卡逻辑、相关测试和部署文档描述随新实现一起删除/改写，不保留双轨分支。

### 3.3 消息卡片

三类报告共用同一个精简卡片构造函数（例如 `reportCard(kind, key)`）：

- **外层请求**由现有 `postWebhook()` 生成：`{ "msg_type": "interactive", "card": <卡片对象> }`，不直接拼 URL 或改传输层。
- **卡片结构**沿用现有 `schema: "2.0"`：

```json
{
  "schema": "2.0",
  "header": {
    "title": { "tag": "plain_text", "content": "AccNews 日报 · 2026-12-31" }
  },
  "body": {
    "elements": [
      { "tag": "div", "text": { "tag": "plain_text", "content": "查看链接：https://news.example.com/daily/2026-12-31" } },
      {
        "tag": "button",
        "type": "primary",
        "text": { "tag": "plain_text", "content": "查看本期日报" },
        "behaviors": [{ "type": "open_url", "default_url": "https://news.example.com/daily/2026-12-31" }]
      }
    ]
  }
}
```

- 标题统一用 `reportIssueName(SITE.name, kind, key)`，不写死站名。
- 按钮文案：日报 `查看本期日报`、周报 `查看本期周报`、月报 `查看本期月报`。
- 链接统一通过 `dailyUrl(key)`（日报）或 `periodUrl(kind, key)`（周报/月报）生成，始终取 `config.siteUrl`，不取请求 Host。
- 卡片不列新闻条目、不列原文链接、不因内容多少拆卡；正文只有链接行和按钮，单条请求远小于飞书自定义机器人 20 KB 限制。空报告也只需展示标题和链接，不依赖报告正文非空。
- 卡片文本同时保留完整 URL，便于群成员复制；飞书内点击按钮或链接均以匿名身份打开公开报告页，无需登录。

### 3.4 生成后触发、去重与补发

沿用 `apps/worker/src/schedules.ts` 的 `reports.notify` 每 5 分钟扫描，不改变成刊事务和模型调用边界：

1. `reportPushConfigured()` 保持要求 `config.feishuContentPushEnabled === true` 且 `FEISHU_REPORT_WEBHOOK_URL` 非空；`when` 在 worker 启动时求值，所以修改 `.env` 后必须重建/重启 worker。仍使用 `feishuBusyUntil` 在整点/半点窗口延后到下一次扫描。
2. `pushDueReports(now)` 只处理 `feishu-app-reports` 且 `enabled=true` 的目标，依次检查当期键 `dueDaily(now)`、`dueWeekly(now)`、`dueMonthly(now)`：
   - 要求 `reports` 有对应 `kind/key` 行，且 `created_at >= target.enabled_at`（`enabled_at` 为 NULL 时不限制）。
   - 要求 `deliveries` 中不存在同一 `target_key` 和 `dedupe_key = 'report:<kind>:<key>'` 的记录（含 `skipped/failed/unknown/sent`）；存在任何状态都不再自动发送。
   - 调用 `loadReport(kind, key)` 读取公开报告；读不到时跳过，留待下次扫描。
3. 构造上述单卡，调用一次：

   `deliverContent({ subjectKind: "report", subjectId: `${kind}:${key}`, dedupeKey: `report:${kind}:${key}`, contentAt: issue.created_at, card })`

   `deliverContent()` 内只命中 `feishu-app-reports`（`subjectKind='report'` 只允许报告目标），写入 `pending` 占位后发送，最终落 `sent/failed/unknown/skipped`。
4. 报告在数据库事务提交后到下一次 `reports.notify` 发出，正常延迟 0–5 分钟，不阻塞成刊。
5. 不自动重复发送的场景：
   - 开启目的地前已生成的当期报告（`created_at < enabled_at`）不补推。
   - `composeDueReports()` 补写的非当前期历史缺期不推送，因为只查当前 `due*` 键。
   - 同一期报告被人工更正（`revision`、`content`、`generated_at` 变化但 `created_at` 不变）不重新推送。
   - 并发/重叠的执行靠目标行锁和 `(target_key, dedupe_key)` 唯一约束抢占。
   - 发送返回 `failed` 或 `unknown` 后，下一次扫描不会自动重试，等待人工核对后处理。

### 3.5 发送结果与人工处理

复用 `postWebhook()` / `sendWebhook()` 现有判定，不新增传输分支：

| 飞书响应 | 投递状态 | 说明 |
|---|---|---|
| HTTP 2xx 且 JSON `code === 0`（或兼容字段 `StatusCode === 0`） | `sent`，写 `sent_at` | 记录截断后的响应 |
| HTTP 4xx，或响应明确返回数字 `code !== 0`（如关键词校验失败 19024、IP 不在白名单 19022、机器人被移除） | `failed` | 不自动重发，进入现有失败告警 |
| 连接异常、超时（15s）、HTTP 5xx、非 JSON 响应、无法确认成功的响应 | `unknown` | 可能已送达，绝不自动重发 |

- 进程在 `sending` 中崩溃且超过 15 分钟：现有 `ops.recover -> markStaleDeliveries()` 标为 `unknown`；`pending` 超时标为 `failed`。
- 现有 `operations/alerts.ts` 的投递失败/未知告警和 `admin/runs.ts` 的 `runsOverview()` 直接统计这些行，告警目标名称取 `notify_targets.note`。
- 运维人工处理使用 `resolveDelivery(id, { outcome, note }, actor)`：
  - `sent`：核对群里已有卡片，标记已送达；
  - `drop`：决定不补发，标记 `skipped`；
  - `resend`：确认群里没有后补发已存 `deliveries.payload` 卡片，发送前会检查安全阀和目的地启用状态；若 webhook 已关停/换群，先修正配置再补发。
- 排查按 `target_key = 'feishu-app-reports'` 查询 `deliveries` 的 `status, attempts, response, created_at, sent_at`。Webhook URL 带访问令牌，不写入响应摘要、日志或文档示例。

## 4. 飞书自定义机器人准备与安全设置

按官方“自定义机器人使用指南”完成：

1. 在目标飞书群中打开群设置 -> 群机器人 -> 添加机器人 -> **自定义机器人**，命名为便于识别的报告机器人并加入群。
2. 复制该机器人的 Webhook 地址，形如 `https://open.feishu.cn/open-apis/bot/v2/hook/<token>`，填入 `.env` 的 `FEISHU_REPORT_WEBHOOK_URL`。Webhook 地址相当于发送凭证，不提交仓库、不发给无关人员；泄露后在机器人安全设置中重置。
3. 配置安全设置（自定义机器人推荐至少开启一种，否则拿到 URL 的任何人都能发消息）：
   - **自定义关键词**（推荐，配置最简单）：在飞书机器人安全设置中填写关键词，例如 `查看链接`（每张卡片正文都包含该词），或填写站名 `SITE.name`（三类报告标题都包含站名）。飞书关键词只匹配文本/标题值，不匹配链接 `href`；关键词校验失败返回 `code=19024, msg="Key Words Not Found"`。若修改站名或卡片文案，需保持关键词仍出现在卡片文本中。
   - **IP 白名单**：填写部署 worker 的出网公网 IP 或网段（最多 10 项）；不在白名单返回 `code=19022, msg="Ip Not Allowed"`。Docker/NAT/代理出口 IP 可能变化，配置前先确认实际出网地址。
   - **不要开启“签名校验”**：当前 `postWebhook()` 不携带 `timestamp` / `sign`，也没有配置签名密钥；开启后发送会失败。若安全要求必须用签名校验，需另行增加密钥环境变量（如 `FEISHU_REPORT_WEBHOOK_SECRET`）和 HMAC-SHA256 签名逻辑（以 `timestamp + "\n" + secret` 为密钥，对空字符串计算 HmacSHA256 后 Base64，时间戳误差不超过 1 小时），本次不包含。
4. 发送限制与格式核对：自定义机器人请求体上限 20 KB、约 100 次/分钟和 5 次/秒；本方案每期只发一张小卡片，且 `webhookTurn` 串行限速，不触发上限。请求体为 `{"msg_type":"interactive","card":{...}}`，与仓库现有自定义机器人卡片发送方式一致。
5. 上线前可在该群用同一 URL 发一条测试消息验证机器人在群、安全设置和关键词匹配正常。

## 5. 代码与文档改动清单

| 文件 | 改动 |
|---|---|
| `packages/backend/src/notify/deliver.ts` | `FEISHU_REPORT_TARGET` 改为 `"feishu-app-reports"`；`ensureContentTargets()` 只插入 `feishu-app-reports` 行（`kind='feishu_webhook'`、`config_ref='FEISHU_REPORT_WEBHOOK_URL'`、`enabled=false`、更新 `note`），移除旧 `feishu-reports` 默认行；其余投递/重发/去重逻辑沿用 |
| `packages/backend/src/notify/reports.ts` | 增加三类报告共用的精简链接卡片函数；删除 `dailyCards()` 及日报逐条摘要/原文/拆卡逻辑；`pushDueReports()` 改为每期只调用一次 `deliverContent()`；保留 `reportPushConfigured()`、`due*` 当前期判定、`enabled_at` 和 `NOT EXISTS` 防重 |
| `apps/worker/src/schedules.ts` | 无需改调度结构；如注释提到报告卡片/目的地，改成只提 `feishu-app-reports` 与自定义机器人 |
| `.env`（本地，不提交） | 已放开 `FEISHU_REPORT_WEBHOOK_URL=`，填入真实报告群自定义机器人地址；`FEISHU_CONTENT_PUSH_ENABLED` 部署启用时改 `true` |
| `.env.example` | 已把 `FEISHU_REPORT_WEBHOOK_URL=` 从注释示例改为独立配置行，并注明对应 `feishu-app-reports` 和自定义机器人；不加入任何 `chat_id` 或自建应用变量 |
| `docs/deploy.md` | “通知目的地”小节把报告群键从 `feishu-reports` 改为 `feishu-app-reports`，说明自定义机器人获取地址/安全设置、`FEISHU_REPORT_WEBHOOK_URL` 配置、只启用该目的地、旧键停用说明；删除旧“日报卡片列出要闻…拆卡”描述，改为“每期一张精简链接卡片”；升级说明写明无数据库迁移、旧 `feishu-reports` 历史行保留但不再读写 |
| `tests/deliveries.test.ts` | 更新现有报告推送测试（见第 7 节），删除拆卡/part 编号相关旧断言，改为验证单卡、链接、去重和补发 |
| 数据库迁移 | 无新增；不改历史迁移 |
| `packages/contracts`、`apps/web`、`apps/api` | 无改动；公开报告页面与 `AdminNotifyTarget` 类型已满足需求 |

## 6. 部署与启用步骤

关键顺序：**先停用/确认其他目的地关闭 → 填入 webhook 地址 → 重建 worker → 最后启用 `feishu-app-reports`**，避免启用前旧报告被补推或误向其他群发送。

1. 上线前备份并按 `docs/deploy.md` 正常更新流程构建。首次启动新 worker 时 `ensureContentTargets()` 会自动插入默认关闭的 `feishu-app-reports` 行，无需数据库迁移。
2. 填好 `.env`（本地 `.env` 已有空配置行，填入真实地址；不要把真实地址提交到 git）：

   ```dotenv
   SITE_URL=https://<群成员可访问的站点域名>
   FEISHU_CONTENT_PUSH_ENABLED=false   # 先保持关闭，核对目的地后再改为 true 并重建 worker
   FEISHU_REPORT_WEBHOOK_URL=https://open.feishu.cn/open-apis/bot/v2/hook/<token>
   ```

   `FEISHU_INTERNAL_ENABLED` 保持 `false` 或按原有告警需求配置，与报告推送无关。
3. 构建并用新代码重建 worker（Docker 部署示例，非 Docker 重启 worker）：

   ```bash
   docker compose build worker
   docker compose up -d --force-recreate worker
   ```

4. 查询所有目的地，确认 `feishu-app-reports` 已创建且 `enabled=false`、`config_ref='FEISHU_REPORT_WEBHOOK_URL'`、`kind='feishu_webhook'`；若旧 `feishu-reports` 或其他内容群处于启用状态，先关闭：

   ```bash
   docker compose exec -T worker node --input-type=module -e '
   import { listTargets } from "./packages/backend/src/admin/settings.ts";
   import { closeDb } from "./packages/backend/src/db.ts";
   try { console.log(await listTargets()); } finally { await closeDb(); }
   '
   ```

   对不需要的目的地执行（示例关闭旧报告键，其余同理）：

   ```bash
   docker compose exec -T worker node --input-type=module -e '
   import { setTargetEnabled } from "./packages/backend/src/admin/settings.ts";
   import { closeDb } from "./packages/backend/src/db.ts";
   try { console.log(await setTargetEnabled("feishu-reports", false, "报告推送改用 feishu-app-reports 自定义机器人", "operator")); } finally { await closeDb(); }
   '
   ```

   若目标不存在，`setTargetEnabled()` 返回 `null`，属正常。同时确认 `feishu-content-main`、`feishu-content-mirror`、`dingtalk-content-main` 等目录里没有其他启用的内容目的地被总安全阀带着发消息。

5. 把 `.env` 的 `FEISHU_CONTENT_PUSH_ENABLED` 改为 `true`，重新加载 worker 配置（Docker 执行 `docker compose up -d --force-recreate worker`）。`.env` 修改后不重建/重启 worker 不会生效。
6. **最后启用 `feishu-app-reports`**。启用会把 `enabled_at` 刷新为当前时间，启用前已生成的报告不会被补推；检查返回结果 `pushEnabledHere === true`：

   ```bash
   docker compose exec -T worker node --input-type=module -e '
   import { setTargetEnabled } from "./packages/backend/src/admin/settings.ts";
   import { closeDb } from "./packages/backend/src/db.ts";
   try { console.log(await setTargetEnabled("feishu-app-reports", true, "启用飞书自定义机器人报告群推送", "operator")); } finally { await closeDb(); }
   '
   ```

   若 `pushEnabledHere` 为 `false`，检查 `FEISHU_CONTENT_PUSH_ENABLED` 是否精确为小写 `true` 并重新加载 worker。若曾提前启用过，关闭后重新开启会刷新 `enabled_at`，不会把关闭期间生成的报告补发进群。

7. 验证：
   - 在测试群或预发布环境等待下一期日报/周报/月报（或在测试库插入当期测试报告并用测试 webhook 地址触发），确认只收到 1 条卡片，标题含站名与报告期，按钮和完整链接均可匿名打开本期页面。
   - 查询 `deliveries` 中 `target_key='feishu-app-reports'` 的记录，确认 `status='sent'`、`sent_at` 非空、`attempts=1`。
   - 不要用正式群伪造数据库报告做测试；用测试群或仅发送一条明确标为“测试”的卡片验证自定义机器人地址与安全设置即可。
8. 停用：`setTargetEnabled("feishu-app-reports", false, "停用报告群推送", "operator")`。目的地开关对后续扫描立即生效，无需修改其他目的地。

## 7. 测试计划

所有自动化测试不访问真实飞书：`tests/setup.ts` 已将 `FEISHU_CONTENT_PUSH_ENABLED` 设为 `"false"`，用例中按现有方式临时修改 `config.feishuContentPushEnabled`（或在子进程设置环境变量验证 `when`），拦截 `globalThis.fetch` 模拟 webhook 响应，并恢复现场。时间显式传入带 `+08:00` 的 `Date`，不依赖运行机器时区。测试并入现有 `tests/deliveries.test.ts`，不新开文件；删除已被替换的日报拆卡测试。

必须覆盖的行为：

1. **默认目的地**
   - `ensureContentTargets()` 创建 `feishu-app-reports`，字段为 `enabled=false`、`kind='feishu_webhook'`、`config_ref='FEISHU_REPORT_WEBHOOK_URL'`；重复执行不覆盖已启用状态。
   - 新部署不再创建旧 `feishu-reports` 目标；已有旧行不会收到 `pushDueReports()` 的投递（只查询并能匹配新键）。
   - 精选卡片不会投递到报告目的地；`setTargetEnabled()` 返回的 `pushEnabledHere` 随总安全阀变化并写审计。
2. **三类报告各一条、内容正确**
   - 为当前 `dueDaily/dueWeekly/dueMonthly` 写入 `created_at >= enabled_at` 的报告，模拟 `fetch` 返回 `{ code: 0 }`。
   - 日报即使含大量条目也只产生 1 个 webhook 请求；周报、月报各 1 个。请求 `Content-Type` 正确，体为 `{ msg_type: "interactive", card }`，`card` 为单卡片；正文和按钮包含 `${config.siteUrl}/daily/<key>`、`/weekly/<key>`、`/monthly/<key>`，不出现原文条目链接或拆卡标题。
   - 自定义 `SITE_URL` 生效，链接不取请求 Host、不是 `localhost`。
3. **去重、历史与修订**
   - 并发调用两次 `pushDueReports(now)` 再加一次顺序扫描：每期只发 1 次、`deliveries` 仅 1 行 `sent`。
   - 启用前已生成的当期报告（`created_at < enabled_at`）不发送；非当前期的历史补刊不发送。
   - 已发送报告更新 `content`、`revision`、`generated_at` 后不重发。
4. **失败、补发与安全阀**
   - 返回非 0 `code`（含 19024/19022 模拟）或 HTTP 4xx -> `failed`，后续扫描不自动重发；`resendDelivery()` 在目的地和安全阀开启时重发同一卡片成功。
   - 模拟网络异常/超时/HTTP 5xx/非 JSON -> `unknown`，不自动重发；`markStaleDeliveries()` 将遗留 `sending` 置 `unknown`、`pending` 置 `failed`；`resolveDelivery()` 的 `sent`/`drop`/`resend` 与审计、版本冲突行为正常。
   - `config.feishuContentPushEnabled=false` 时 `deliverContent()` 记 `skipped` 且不发请求；`FEISHU_REPORT_WEBHOOK_URL` 缺失时记 `failed`、`response` 说明 webhook 未配置且不发请求。
   - 全部测试中 `deliveries.response` 不包含 webhook URL 中的 token（模拟 token 值断言不泄漏）。

工程检查（独立 `_test` 库，关闭真实采集、模型与外部推送）：

```bash
npm run typecheck
DATABASE_URL=postgres://127.0.0.1:5432/<名字>_test npm test
npm run build -w @aihot/web && npm run test:web
node scripts/smoke.ts --base http://localhost:3000
```

真实飞书 webhook 冒烟只在测试群用测试机器人手工做一次，CI 不访问 `open.feishu.cn`。

## 8. 验收标准

1. `.env` 填写 `FEISHU_REPORT_WEBHOOK_URL` 并启用 `FEISHU_CONTENT_PUSH_ENABLED=true` 后，目标群通过自定义机器人收到新一期日报、周报、月报各一条卡片消息；不需要配置任何飞书自建应用、`chat_id` 或 `FEISHU_APP_ID`。
2. 每条消息是单张卡片，展示站名与报告期，包含完整查看链接和可点击按钮，链接可在无登录浏览器打开对应公开报告页。
3. 只启用 `feishu-app-reports` 时消息只进入该 webhook 对应的群；其他目的地均未启用。
4. 同一期报告不会因重扫、worker 重启、内容修订而重复发送；启用前历史报告、后台补写的往期报告不推送。
5. 关键词/IP 校验失败、机器人被移出群、webhook 配置错误记为 `failed` 且不自动重试；网络超时等记为 `unknown` 且不自动重试；均进入现有告警和运行记录。
6. 安全阀关闭时零外发；代码、日志、测试样例和文档中不出现真实 webhook token；无新增数据库迁移，不改前端和公开 API。
