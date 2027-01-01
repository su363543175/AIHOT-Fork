# 后台管理系统需求文档

状态：已确认（第 10 节的决策已生效，可作为实现依据）  
范围：管理员登录、环境变量配置、信源管理  
位置：由站点模块实现（`modules/`），不改回已退场的引擎网页后台

## 1. 背景与现状

这几条决定了后台能做什么、放在哪里：

- 引擎自带的网页后台已退场（见 `docs/deploy.md` “退场引擎网页后台与 `ADMIN_PASSWORD`”）：`/admin`、`/admin/login`、`/api/auth/*` 和引擎 `/api/admin/*` 写接口都不再提供，`ADMIN_PASSWORD` 和 `site/site.ts` 的 `ADMIN` 不再读取。旧表 `admin_users`、`admin_sessions` 标记为待移除，不恢复使用。
- 现在的后台只有“模块后台页”：模块在 `module.ts` 里声明 `admin: true` 的页面会挂到 `/admin/*` 的独立后台外壳（`apps/web/app/routes/admin/module-layout.tsx`）下，导航项由 `nav` 决定；谁能进入由站点模块提供的 `ServerModule.admin(cookieHeader)` 决定（`packages/backend/src/admin/preview.ts` 的 `adminPagePrincipal`）。
- 现有后台接口守卫 `/api/admin/preview`、`/api/admin/page-access`（`apps/api/src/routes/admin-auth.ts`）只放行 `GET`、`HEAD`，管理页数据是只读的。登录和写操作需要模块自己提供身份、写接口和 CSRF/来源校验。
- 日常运维函数已经存在，都在 `packages/backend/src/admin/`：信源用 `sources.ts`（`listSources`、`sourceDetail`、`previewSource`、`previewStoredSource`、`createSource`、`updateSource`、`fetchNow`），设置用 `settings.ts`。目前没有网页入口，靠脚本调用。
- 环境变量在进程启动时读取：`packages/backend/src/config.ts` 在模块加载时快照 `process.env`，`credentials()` 按凭据组（models、collectors、integrations、auth）读取并缓存。改了 `.env` 或凭据文件，需要重启 API 和 worker 才生效；网页进程只拿 `SITE_URL`、`API_BASE_URL` 等公开地址。
- 信源存在数据库里，首次启动从 `industry/sources.json` 导入（`scripts/seed.ts`），之后以库里的为准。

## 2. 目标与范围

目标：管理员通过浏览器登录后台，完成两件事：配置 `.env` 中的参数；查看、新增、试抓、编辑、暂停和恢复信源。所有改动留审计记录，不破坏现有的采集、发布和付费保护规则。

本期范围内：

- 管理员登录、退出、会话管理。
- 列出并分类展示 env 参数，编辑允许在线修改的白名单参数并保存，明确显示何时生效。
- 信源列表、详情、新建（含预览抓取）、编辑、启停、手动抓取。

本期不做（保持现状）：

- 不恢复引擎网页后台的内容诊断、模型与评测、运行记录、付费预算、通知目的地、反馈、二维码设置等页面；这些继续用 `packages/backend/src/admin/` 函数和脚本。
- 不修改公开页面、公开 API、RSS、MCP 的读取层和输出。
- 不在后台页面触发模型调用；不绕过付费回执与预算熔断。

## 3. 角色与权限

- 只有管理员能进入后台和调用后台写接口；公开访客、普通读者一律不可见。
- 未登录访问任何 `/admin/*` 管理页或后台接口时，按现有约定返回 404 或 401（页面返回站点 404，接口返回 401），不泄露后台地址和内容。
- 管理员账号与密码哈希保存在数据库，可存在多个管理员，权限相同；不提供多角色、外部登录和自助找回密码流程。已登录管理员可在后台新增管理员账号，并为任意管理员账号修改密码。
- 生产环境不允许 `DEV_AUTH_*` 免登录后门；开发免登录只在非 production 保留。

## 4. 登录与会话

### 4.1 登录

- FR-AUTH-01：提供管理员登录入口和登录表单（账号 + 密码）。登录入口独立于 `/admin` 外壳，页面带 `noindex, nofollow`，未登录时不被重定向到公开站点的登录页（引擎没有公开登录页）。
- FR-AUTH-02：管理员身份由站点模块的 `ServerModule.admin(cookieHeader)` 提供，会话 Cookie 同时用于模块后台页和管理接口，保证“页面能进”和“接口能用”是同一身份。
- FR-AUTH-03：管理员账号和密码哈希保存在模块自己的 `admin_console_admins` 表中，密码至少保存加盐 scrypt 哈希，不保存明文；每个账号记录用户名、密码哈希、创建者、创建时间和更新时间。初始账号由部署者在 `.env`（或凭据组 `auth`）中配置 `ADMIN_USERNAME` 与 `ADMIN_PASSWORD_HASH`，API 在管理员表为空时将其导入为第一个管理员；导入后以数据库为准，修改 `.env` 不再影响登录。后台不提供无密码的初始化入口。
- FR-AUTH-04：生产环境若数据库没有管理员且没有可导入的初始凭据，后台页面关闭并拒绝访问（登录返回 503 并说明如何初始化），不自动生成弱口令。管理员忘记密码时由另一位管理员在后台重置；所有管理员都忘记时，部署者清空 `admin_console_admins` 表并在 `.env` 中设置新的初始凭据后重新导入（旧会话随表清空失效，具体操作见 `docs/deploy.md`）。

### 4.2 会话

- FR-AUTH-05：登录成功后写入 HttpOnly 会话 Cookie，生产环境带 `Secure`，`SameSite=Lax`；会话记录存数据库（模块自己的表，不复用已退场的 `admin_sessions`），数据库只存会话令牌的哈希。
- FR-AUTH-06：会话有有效期（建议空闲 12 小时、最长 7 天），过期需重新登录；退出登录立即失效并清 Cookie；修改某个账号的密码后，该账号的所有旧会话立即失效（修改的是当前登录账号时，后端签发新会话保持当前页登录；修改其他账号时，对方旧会话在下次请求被拒绝）。部署者清空管理员表并重新导入初始账号也会让旧会话失效。
- FR-AUTH-07：登录失败限流（按账号和 IP），连续失败后短时锁定或延迟响应，防止爆破；返回统一错误文案，不区分账号不存在还是密码错误。
- FR-AUTH-08：后台所有页面和接口响应 `Cache-Control: private, no-store`，页面带 `X-Robots-Tag: noindex, nofollow`。
- FR-AUTH-09：写接口校验 `Origin`/`Referer` 与 `SITE_URL` 一致并携带 CSRF 防护（SameSite Cookie + 自定义请求头或令牌），拒绝跨站提交。
- FR-AUTH-10：记录登录成功、登录失败、退出、新增管理员、密码变更的审计日志（含操作者、被操作的账号、IP、时间，不记录密码或密码哈希）。

### 4.3 管理员账号管理

- FR-AUTH-11：后台提供“管理员”页面，列出所有管理员账号的用户名、创建者、创建时间、最近修改时间；任何接口都不返回密码哈希。
- FR-AUTH-12：已登录管理员可新增管理员账号：用户名唯一（3–40 位，字母或数字开头，可含 `.`、`_`、`-`），密码至少 8 位；创建时生成加盐 scrypt 哈希，写 `admin.create` 审计（不记录密码和哈希），用户名重复返回 409 并提示。
- FR-AUTH-13：已登录管理员可为任意管理员账号（包括自己）设置新密码，不要求输入原密码；新密码至少 8 位，写入新的加盐哈希并更新修改时间，旧会话立即失效（当前账号改自己密码时签发新会话保持登录），写 `admin.password_change` 审计（不记录密码和哈希）。
- FR-AUTH-14：管理员账号管理页和写接口沿用第 4 节的身份、私有缓存、noindex 和写请求来源/自定义头校验；本期不提供删除、停用或修改用户名的入口。

## 5. 环境变量配置

### 5.1 参数分类与可编辑范围

后台按 `.env.example` 的用途分组展示参数（站点与密钥、模型、向量、分步模型、付费采集服务、飞书、钉钉、其他、安全阀、部署相关）。采用分层：**运行期配置存数据库，保存后即生效；启动/部署类参数留在 env 或挂载的凭据文件，保存后需重启**。每个参数必须归入三类之一：

- **在线编辑，存数据库**：安全阀（`COLLECT_ENABLED`、`MODEL_CALLS_ENABLED`、`FEISHU_*_ENABLED`、`DINGTALK_CONTENT_PUSH_ENABLED`、`INDEXNOW_SUBMIT_ENABLED`、`BAIDU_PUSH_ENABLED`）、模型与向量（`LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL`、`LLM_EXTRA_JSON`、`LLM_VISION`、`LLM_JSON_MODE`、`LLM_REASONING_TOKENS`、`EMBEDDING_*`、`DASHSCOPE_API_KEY`）、分步模型（`*_MODEL` 及各家服务商 base/key）、第三方服务 key（`SOCIALDATA_API_KEY`、`JINA_API_KEY`、`GITHUB_TOKEN`、`INGEST_TOKEN`）、通知（`FEISHU_REPORT_WEBHOOK_URL`、`FEISHU_PUSH_*`、`FEISHU_APP_*`、`FEISHU_INTERNAL_*`、`FEISHU_ALERT_*`、`DINGTALK_PUSH_*`、`WEBHOOK_HUB_*`）、搜索与推送开关配套参数（`INDEXNOW_KEY`、`BAIDU_PUSH_TOKEN`）、告警阈值（`ALERT_QUIET_MINUTES`）、图片代理上限（`IMGPROXY_UPSTREAM_*`）、`MCP_ALLOWED_HOSTS`。
- **挂载配置文件，重启生效**：`SITE_URL`、`SESSION_SECRET`、`IMG_PROXY_SIGN_SECRET`、`INGEST_RATE_LIMIT`、`EGRESS_PROXY_URL`、`EGRESS_DNS_UPSTREAMS`、`EGRESS_PIN_DNS`、`PRIVATE_FEED_HOSTS`、`LOG_LEVEL`、`DATABASE_POOL_MAX`、`AIHOT_RELEASE`、`AIHOT_ENVIRONMENT`、数据库备份配置（`DB_BACKUP_*`）。这些在连接数据库、启动 web 或进程初始化前就要用到，不能等数据库。
- **禁止展示或修改**：`DATABASE_URL`、`POSTGRES_*`、`NODE_ENV`、`PORT`、`API_BASE_URL`、`SITE_DOMAIN`、`AIHOT_DATA_DIR`、`AIHOT_CREDENTIALS_DIR`、`DEV_AUTH_*`、`ALLOW_PRIVATE_NETWORK_FETCH`、`ADMIN_USERNAME`、`ADMIN_PASSWORD_HASH`（初始导入账号用，之后在后台“管理员”页维护）、`ADMIN_CONFIG_SECRET`（配置加密主密钥）。这些属于部署形态、初始引导或会绕过安全边界，只在 `.env` 里改。

具体白名单在实现前由部署者确认，确认后写进模块配置，不在页面里提供任意 key 的新增。

### 5.2 展示

- FR-ENV-01：按分组列出参数，每项显示：变量名、中文说明（与 `.env.example` 一致）、当前来源（进程环境变量 / 凭据文件 / 默认值 / 未设置）、是否已配置、是否生效（见 5.5）。
- FR-ENV-02：密钥类参数（名称含 `KEY`、`SECRET`、`TOKEN`、`PASSWORD`、`WEBHOOK_URL` 等）只显示是否已配置和脱敏末四位（或不显示任何片段），不回传完整值到浏览器，也不写进页面 HTML、日志和审计详情。
- FR-ENV-03：`*_ENABLED` 开关统一显示为开关控件，只写入字面量 `true` 或 `false`，与 `.env.example` 中“只认 true”的约定一致。

### 5.3 编辑与校验

- FR-ENV-04：保存前按变量校验格式：整数范围、布尔、HTTP(S) 地址、JSON（如 `LLM_EXTRA_JSON`）、长度与字符格式（如 `INDEXNOW_KEY` 为 32 位十六进制）、模型预设名与所需服务商 key 的依赖关系。校验失败不保存，指出具体字段和原因。
- FR-ENV-05：密钥输入框留空表示“不修改”；提供“清除”操作（直接生效，不弹二次确认，写审计并脱敏记录）。密钥值只从后端直接写入存储，不经过前端回显。
- FR-ENV-06：保存前展示 diff 摘要（密钥只显示“已设置→已修改/已清除”），并校验版本号，避免多人同时编辑互相覆盖（冲突返回 409 并提示刷新）。理由选填，不强制填写。
- FR-ENV-07：关闭安全阀（把 *ENABLED 设为 false 或清空）不应被其他校验阻塞，保证随时能停掉采集、模型调用和外部推送。
- FR-ENV-08：不允许通过后台修改 `DEV_AUTH_*`、`ALLOW_PRIVATE_NETWORK_FETCH` 等生产拒绝或安全相关的部署变量；保存逻辑对白名单外的 key 一律拒绝。
- FR-ENV-09：修改付费服务相关参数前后继续遵守预算熔断和回执机制，后台不提供绕开预算限制的入口。

### 5.4 存储与生效（需求层面）

- FR-ENV-10：第一类运行期参数保存到数据库表（模块表，每项含值、是否密钥、版本、更新人、更新时间）；密钥类值使用主密钥加密后存储。主密钥是 16 位随机码（如部署时生成的 16 位随机十六进制，由 `scripts/init-env.ts` 生成或部署者设置），本身只放在 env 或凭据文件中，不存数据库、不写日志；后端用 KDF 派生出加密密钥，不直接拿 16 位字符串当分组算法密钥。第二类参数保存到挂载进容器的配置文件（`AIHOT_CREDENTIALS_DIR` 下的分组文件，其次 `.env`），写入需原子替换（临时文件 + rename），文件权限收紧为仅属主可读写，并在写入前保留上一版本备份；Docker 部署需把凭据目录或 `.env` 挂载进 api 容器。
- FR-ENV-11：保存第一类参数后立即生效：API 和 worker 读取同一份数据库配置，通过数据库版本号/通知刷新进程内缓存（允许秒级延迟，页面上限内显示“已生效”）。保存第二类参数后明确提示“需重启 API 和 worker 生效”（如为 Docker，提示 `docker compose up -d --force-recreate api worker`），并区分展示每个进程当前实际加载的值和文件里保存的值，不把“已保存”显示成“已生效”。个别仍只能启动时读取的运行期参数，保存后如实标为“需重启”并从“已生效”清单中排除。
- FR-ENV-12：配置页能看到最近修改记录（谁、何时、改了什么、理由可为空），密钥部分脱敏；支持回滚到历史版本（不弹二次确认，写审计并脱敏记录；回滚也按第一/第二类分别生效或重启）。配置回滚属于本期验收项。
- FR-ENV-13：数据库不可用或配置文件无法写入（容器只读、没有挂载）时，页面给出明确原因和替代操作说明，不显示保存成功。
- FR-ENV-14：运行期参数读取失败时的保底：进程使用最近一次成功加载的配置（或启动时的 env 值）并告警；安全阀在无法确认时保持上一次已确认值，首次读取失败按关闭处理，确保不会因数据库故障意外打开采集、模型调用或推送。

### 5.5 与现有配置机制的关系

- 不把 ENV 全部迁入数据库：`DATABASE_URL`、连接池、web 用的 `SITE_URL`/`API_BASE_URL`、数据目录、日志、worker 定时任务是否注册等，在建库、启动 web 或进程初始化前就要用，必须继续从 env 或挂载凭据文件读取；web 进程按仓库红线不碰数据库。
- 新增一层运行期配置解析：读取顺序为“数据库 → 进程环境变量 / 凭据文件 → 代码默认值”，统一由后端提供，不在页面里复制默认值。需要把相关读取点从“模块加载时快照 `config.ts` / `credentials()` 缓存”改为按调用读取这层解析（例如 `providers/llm.ts`、`editorial/models.ts`、`notify/` 和各类 `*_ENABLED` 判断）；`config.ts` 继续负责启动/部署类参数。
- 数据库存运行期配置的代价要在实现中承担：密钥加密与主密钥管理、备份中仍可能包含密文、跨进程缓存刷新、数据库故障时的保底、`scripts/` 与测试在无数据库配置时退回 env/默认值。不为了即时生效在网页进程缓存密钥，也不新增公开接口暴露配置。
- 所有已有安全阀行为、生产启动校验（`assertProductionSecrets`）、`PLACEHOLDER` 校验、付费回执与预算熔断继续有效。

## 6. 信源管理

页面建议拆成“信源列表”和“新增信源/信源详情”页，均挂在模块后台外壳下，读接口只读、写接口按第 4 节鉴权。

### 6.1 列表

- FR-SRC-01：列表展示：名称、ID、类型、分级、状态（启用/暂停）、健康度（正常/降级/失败）、连续失败次数、抓取间隔、最近成功/抓取时间、最近错误摘要、近 7 天入库数、近 30 天精选数、下次抓取时间。
- FR-SRC-02：支持筛选和分页：关键字（名称、ID、配置内容）、类型、健康度、是否启用、参与模式、用途；每页 100 条，展示总数、启用数、失败数、降级数。排序沿用后端：启用优先，失败、降级靠前。
- FR-SRC-03：列表数据直接调用 `listSources` 的语义，不另写一套统计 SQL。

### 6.2 新增信源

- FR-SRC-04：提供新建表单，字段与 `createSource` 一致：ID（`^[a-z0-9][a-z0-9-]{2,79}$`）、名称、类型（`rss`、`web_list`、`json_list`、`x_search`、`mp_account`、`external`，以及模块通过 `sourceKinds` 支持的额外类型）、采集配置、分级 `tier`（默认 `T2`）、类别 `selection_class`（来自行业包 `industry/selection.ts`，可为空）、参与模式（默认 `editorial`）、所属公司 `owner_entity_id`、抓取间隔、标签、用途 `uses`、站内全文 `site_fulltext`、再分发全文 `syndicate_fulltext`。
- FR-SRC-05：采集配置按类型给出字段说明和示例（参照 `docs/sources.md`），支持表单和 JSON 编辑，提交前用后端 `config-keys.ts` 校验，未知或不适配当前类型的配置项拒绝保存并指出键名。
- FR-SRC-06：支持“预览抓取”（调用 `previewSource`）：展示耗时、条目总数和前 20 条标题、原文链接、发布时间、摘要，不写入文章库。预览按钮旁提示会发起外部请求，X 和 Jina 可能产生费用并经过回执与预算；`COLLECT_ENABLED=false` 不阻止手动预览。
- FR-SRC-07：创建前做重复检查（`sourceIdentity` / `findDuplicateSource`）：相同地址或账号的信源不允许新建，提示已存在的信源名称和 ID；ID 重复返回冲突提示。地址变更保存时同样检查。
- FR-SRC-08：默认值遵守现有规则：`site_fulltext` 默认关闭（只展示摘要和原文链接），开启时提示需来源明确允许，并说明会影响公开出口的展示；Jina 列表抓取间隔不低于后台最低值 10 分钟；间隔范围 1–1440 分钟。
- FR-SRC-09：创建成功后记录 `source.create` 审计（操作者、时间、完整配置），并进入正常抓取调度（`next_fetch_at` 立即生效）；提示用户可去详情页查看首次抓取结果。

### 6.3 详情、编辑与启停

- FR-SRC-10：详情页展示信源完整配置、近 30 次抓取记录（状态、发现数、新增数、错误）、近 30 条入库资料及是否精选、统计、审计历史；密钥类字段（如请求头、凭据）按 5.2 脱敏，或只显示“已配置”。
- FR-SRC-11：编辑沿用 `updateSource` 的约束：提交带版本号（`updated_at`），冲突时提示刷新；可编辑字段与 `EDITABLE` 一致；理由选填，不强制填写；仅 RSS、网页列表、JSON 列表之间允许调整采集类型，且必须提供完整配置、不能扩大既有 `publishedAfter` 范围。
- FR-SRC-12：暂停/恢复通过 `enabled` 更新，暂停后 `health` 显示 `paused`，恢复后重新调度；暂停/恢复写审计。微信公众号暂停后外部推送按现有约定返回 409。
- FR-SRC-13：修改会影响公开结果的字段（`kind`、`participation_mode`、`site_fulltext`、`syndicate_fulltext`、`tier`、`name`、`owner_entity_id` 及发布者相关配置）后，按现有逻辑触发重新发布，页面显示“正在重新发布/已重新发布”的状态或提示。
- FR-SRC-14：提供“立即抓取”（调用 `fetchNow`）：返回任务已排队或已完成；对 `mp_account` 或无手动抓取能力的类型按现有逻辑处理并给出说明。手动抓取写 `source.fetch` 审计。
- FR-SRC-15：所有写操作只在后端执行，前端不直接接触数据库和密钥；模块自身的 `sourceKinds` 钩子（`beforeConfigChange`、`resumed`、`fetchNow`）继续生效。

### 6.4 错误与边界

- FR-SRC-16：保存失败、预览失败（如原文页全部读取失败）、配置不支持、版本冲突、重复信源都显示后端给出的具体原因，不吞掉错误；网络或服务异常时保留用户已填内容。
- FR-SRC-17：删除信源不在本期范围；不要的信源用暂停（与现有约定一致，避免误删已有文章和统计）。

## 7. 接口与数据（实现方向）

以下为建议形态，实现时按仓库约定落位：

- 后台功能做成一个站点模块（如 `modules/admin-console/`），在 `site/modules/index.ts`、`server.ts`、`web.ts` 登记，`site/package.json` 加依赖，Docker 构建同步加 `COPY`。
- 模块 `server.ts` 提供 `admin` 身份识别；`http` 挂载后台接口，路径列进 `module.ts` 的 `apiPaths`。后台页面用 `ModulePage.admin` 声明，页面数据读取走 `adminPageGet`，写操作走模块自己的写接口（POST/PUT），并增加来源/CSRF 校验；不要放宽现有 `/api/admin/*` 只读守卫。
- 写接口直接复用 `packages/backend/src/admin/sources.ts` 的函数（必要时在 `admin/` 顶层补充函数，遵守“admin 是顶层、其他代码不反向依赖”的边界）；运行期配置的读取解析逻辑放在后端公共位置（如 `packages/backend/src/admin/runtime-config.ts` 或 `config.ts` 内新增解析函数），写逻辑作为模块或 `admin/` 的独立模块，不把数据库/文件写入散落在路由里。
- 模块自己的表放在 `modules/<name>/migrations/`（如管理员账号表、登录会话表、运行期配置表、配置修改记录表），从 `0055` 起每个迁移文件只放一条允许在线执行的语句，索引用 `CONCURRENTLY IF NOT EXISTS`，并在 `ServerModule.tables` 里声明保留分类（配置/会话类按 `core`）。运行期配置的密钥列存密文，新增的主密钥环境变量要写进 `.env.example`。
- 接口示例（具体命名以实现为准）：
  - `POST /api/modules/<name>/auth/login`、`POST .../auth/logout`、`GET .../auth/session`
  - `GET /api/modules/<name>/admins`、`POST .../admins`、`POST .../admins/:username/password`
  - `GET /api/modules/<name>/settings/env`、`PUT .../settings/env`、`GET .../settings/env/history`
  - `GET /api/modules/<name>/sources`、`POST .../sources`、`GET .../sources/:id`、`PATCH .../sources/:id`、`POST .../sources/:id/fetch`、`POST .../sources/preview`
- 如新增环境变量（如管理员凭据、配置主密钥）要写进 `.env.example`；行为变化写进 `docs/deploy.md`；信源管理入口变化同步 `docs/sources.md`、`docs/customize.md` 的说明。

## 8. 非功能需求

- 安全：遵守仓库全部红线——前端只通过 HTTP 访问后端、密钥只在后端、公开内容匿名、读者页面不触发模型调用、付费请求经过回执与预算熔断、安全阀只有 `true` 才打开、生产环境拒绝占位密钥和开发免登录。后台所有响应禁止缓存和索引。
- 审计：登录、退出、管理员账号新增、密码变更、env 修改、env 回滚、信源新建/编辑/启停/手动抓取都写入 `audit_log`，含操作者、时间、对象、理由（选填）、变更前后（密钥和密码脱敏，不写明文密码或哈希）。
- 兼容：不改变现有公开站点、RSS、API、MCP、日报周报的输出；不影响 `scripts/` 下的运维脚本；停用模块时站点其余功能照常。
- 可维护：复用 `admin/sources.ts` 与 `config.ts` 的现有规则，不在页面里复制校验逻辑；前端组件沿用后台外壳和现有 UI 控件、触控尺寸与配色。
- 验证：按 `AGENTS.md` 的检查项通过 `npm run typecheck`、测试（含模块测试和架构边界测试）、web 构建与测试、启动后冒烟；测试不访问外部服务、不连真实付费接口，推送保持关闭。新增需求若涉及部署文档说明，同步更新。

## 9. 验收标准

1. 管理员能通过登录页登录，未登录访问 `/admin/*` 页面得到站点 404，访问后台接口得到 401；退出后会话失效；登录失败有限流。管理员可在后台新增管理员账号、为账号修改密码；密码哈希存数据库且任何接口不回显，修改后旧会话失效。
2. 后台按分组展示 env 参数，密钥不回显；修改第一类运行期参数（含安全阀）能通过校验并保存，保存后不重启即在 API 和 worker 生效；修改第二类参数保存后明确提示需重启哪个进程；保存不合法时拒绝并说明原因；安全阀能随时关闭，数据库不可用时按 FR-ENV-14 保底；配置历史可查看并能回滚到历史版本且回滚生效、留审计。
3. 能查看信源列表、筛选、分页；能新建 RSS/网页列表/JSON 等信源，先预览再创建，重复地址被拒绝，配置未知项被拒绝；新信源默认不展示全文。
4. 能编辑、暂停、恢复、手动抓取信源，版本冲突和权限不足有明确提示，敏感字段脱敏；公开结果字段变更会触发重新发布；修改理由可以留空。
5. 所有写操作（含新增管理员、修改密码）都有审计记录且不泄露密钥、密码或密码哈希；现有测试、类型检查和冒烟检查通过。

## 10. 已确认决策

1. **管理员账号与登录方式**：管理员账号和密码哈希存数据库（模块自己的 `admin_console_admins` 表），支持多个权限相同的管理员；已登录管理员可在后台“管理员”页新增账号、为任意账号修改密码；初始账号由 `.env` 中的 `ADMIN_USERNAME`/`ADMIN_PASSWORD_HASH` 在管理员表为空时导入一次；不提供多角色、外部登录、删除账号或页面自助找回密码，忘记密码由其他管理员重置，所有管理员都忘记时由部署者清空管理员表后用 `.env` 重新初始化。
2. **分层方案**：第一类运行期参数存数据库（密钥加密，主密钥放 env）并即时生效；第二类启动/部署参数写挂载配置文件并重启生效；其余只读或禁止修改。
3. **env 可编辑范围**：5.1 的三类清单按文档执行，不再增删参数归属。
4. **功能范围**：本期只做登录、env 配置（含历史与回滚）、信源管理；其余后台功能仍走脚本。
5. **部署形态**：Docker 或本机部署都把凭据目录或 `.env` 挂载进 API 容器以支持第二类参数；配置主密钥为 16 位随机码（由 `scripts/init-env.ts` 生成或部署者设置），存 env 或凭据文件。
6. **操作约束**：修改 env 和信源不强制填写理由；安全阀、密钥清除、全文开关均不弹二次确认；配置回滚列为验收项（见第 9 节第 2 条）。
