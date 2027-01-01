// 这个行业的分类体系：类别、标签词表、机构（主体）名录，以及防止张冠李戴的身份词典。
// 模型按这里的词表打标签，主题页（topics.json）按标签归类，筛选栏按类别分组。
// 换行业时：类别的 key 会出现在网址里（/all?category=…），上线后就不要再改；标签和名录可以随时增减。

/**
 * 网页上的类别（筛选栏、卡片角标、RSS 分类订阅）。key 是网址和接口里的身份，上线后不要改。
 * section 是日报里的分节标题（几个类别可以共用一节，按这里的顺序排）；guide 告诉结构抽取模型这一类收什么、
 * 和相邻类别的边界在哪（总的归类原则写在 prompts/structure.md 里）。
 * commentary 标出评论类（观点、解读）：日报写过的事又有评论类的后续报道，只占一行快讯（报道它的信源够多时除外）。
 * 没归上类的资料在日报里放进第一个 key 为 industry 的类别所在的节（没有就放最后一节）。
 * tagColor 是飞书推送卡片里跟在标题后面的这一类小标签的颜色（飞书 text_tag 的颜色名）。
 * feedLabel 是分类 RSS 标题里的名字（不写就用 label）。公开接口、RSS 和 MCP 里要把一类并进另一类发布，写在站点设置里（site/site.ts 的 PUBLIC_CATEGORIES）。
 */
export const CATEGORIES = [
  { key: "policy", tagColor: "indigo", label: "政策准则", feedLabel: "财会政策与准则", section: "政策与准则", guide: "财政部、中注协、证监会、国资委、税务总局等发布的会计准则、审计准则、财税与国资监管文件、征求意见稿及正式制度变化。只讲某份文件怎么落到具体业务操作、可复用做法的归实践；只谈立场与趋势的归观点。" },
  { key: "research", tagColor: "violet", label: "研究成果", feedLabel: "财会研究成果", section: "研究成果", guide: "以新研究方法、实证发现、调研数据、研究报告、白皮书或案例库为核心的内容，包括会计、审计、税务、管理会计与财务数智化研究。政策原文转载归政策准则，厂商产品白皮书以产品为主的归工具产品。" },
  { key: "practice", tagColor: "green", label: "实践经验", feedLabel: "财会实践经验", section: "实践与案例", guide: "财务共享、司库、业财融合、预算成本、内控审计、会计数智化及 AI+财务中的可复用做法、落地复盘、操作清单、对账分工与经验教训。重点是有具体步骤、口径或可迁移的做法；单纯发布软件归工具产品，只有主张没有做法归观点。" },
  { key: "industry", tagColor: "orange", label: "行业动态", feedLabel: "财会行业动态", section: "行业动态", guide: "已发生的机构与公司经营、人事任免、合作、会议与论坛、处罚与诉讼、项目中标、榜单与人才信息等事实性动态。新闻由当事人发帖、带有态度，也不因此变成观点。" },
  { key: "products", tagColor: "turquoise", label: "工具产品", feedLabel: "财务工具与产品", section: "工具与产品", guide: "财务软件、ERP、共享与司库平台、费控、税务、审计与 AI 财务工具的版本发布、功能更新、接口适配与定价变化。厂商发布的行业报告以研究结论为主时归研究成果。" },
  { key: "opinion", tagColor: "purple", label: "观点解读", section: "观点与解读", guide: "重点是作者的解释、判断、主张、预测、评论或访谈观点，包括专家对政策与行业趋势的解读。有明确可复用做法归实践，有新实证结论归研究，只有态度和预测而无做法归观点。", commentary: true },
] as const satisfies ReadonlyArray<{ key: string; tagColor: string; label: string; feedLabel?: string; section: string; guide: string; commentary?: true }>;

/**
 * 这个行业最受关注的一类发布（财会行业是财政部等部门的正式政策文件）：日报报头的“N 项新政策”、改分类后修订已出的报告都按它数。
 * category 是类别，tag 是标签，两者都对上才算；unit 接在数字后面。
 * leadCategory 可不填：这类发布常由另一类报道领头时写那一类，不填就不这样对齐。
 * 没有这样一类的行业设成 null，报头就不显示这个数。
 */
export const RELEASE: { category: string; tag: string; unit: string; leadCategory?: string } | null = { category: "policy", tag: "政策发布", unit: "项新政策" };

/** 周报月报的总述可以直接写、不必在报道里找到出处的行业通用词（小写）。站名会自动算进去。 */
export const PLAIN_TERMS: readonly string[] = ["mof", "cicpa", "csrc", "sasac", "erp", "esg", "ai", "cpa", "cpv", "ifrs", "gaap", "ipo"];

/**
 * 内容理解一步给每篇资料判的“内容类型”（写在 prompts/content-understanding.md 里，改了类型要同步改那份提示词）。
 * 评分提示词（prompts/selection-score.md）按类型给五个维度不同的权重。
 */
export const ITEM_TYPES = ["policy_release", "research_paper", "practice_guide", "product_launch", "industry_event", "opinion_analysis", "tutorial_explainer"] as const;

// ── 标签词表 ────────────────────────────────────────────────────────────────────────────

/** 每篇资料的第一个标签必须是这些“分类标签”之一。 */
export const CATEGORY_TAGS = [
  "政策发布", "准则/制度", "研究成果", "实践经验", "案例/复盘", "工具产品", "行业动态", "解读/观点", "数据/统计", "标准/指引", "会议/活动", "人事/机构", "其他",
] as const;

/** 可选的主题标签。 */
export const TOPIC_TAGS = [
  "财务会计", "管理会计", "审计", "税务", "资金/司库", "财务共享", "业财融合", "预算/成本", "内控/风险", "报表/披露", "ESG/可持续", "会计数智化", "AI+财务", "会计准则", "财务人才",
] as const;

/** 可选的机构标签（主管部门、学院、事务所与厂商）。 */
export const ENTITY_TAGS = [
  "财政部", "中注协", "北京国家会计学院", "上海国家会计学院", "中兴新云", "用友", "金蝶", "浪潮", "毕马威", "德勤", "普华永道", "安永", "证监会", "国资委", "国家税务总局",
] as const;

/** 模型常写的近义词，统一成词表里的写法。 */
export const TAG_SYNONYMS: Readonly<Record<string, string>> = {
  政策: "政策发布", 通知: "政策发布", 文件: "政策发布", 印发: "政策发布", 法规: "政策发布",
  准则: "准则/制度", 制度: "准则/制度", 办法: "准则/制度", 规定: "准则/制度", 征求意见稿: "准则/制度",
  论文: "研究成果", 研究: "研究成果", 报告: "研究成果", 白皮书: "研究成果", 调研: "研究成果", 案例库: "研究成果",
  实践: "实践经验", 做法: "实践经验", 落地: "实践经验", 清单: "实践经验", 教程: "实践经验", 指南: "实践经验", 技巧: "实践经验",
  复盘: "案例/复盘", 案例: "案例/复盘", 典型案例: "案例/复盘",
  产品: "工具产品", 更新: "工具产品", 发布: "工具产品", 软件: "工具产品", 平台: "工具产品", 系统: "工具产品",
  解读: "解读/观点", 观点: "解读/观点", 评论: "解读/观点", 访谈: "解读/观点", 趋势: "解读/观点",
  数据: "数据/统计", 统计: "数据/统计", 榜单: "数据/统计",
  标准: "标准/指引", 指引: "标准/指引", 规范: "标准/指引",
  活动: "会议/活动", 会议: "会议/活动", 论坛: "会议/活动", 开班: "会议/活动", 培训: "会议/活动",
  人事: "人事/机构", 机构: "人事/机构", 合作: "行业动态", 行业: "行业动态", 动态: "行业动态",
  司库: "资金/司库", 资金: "资金/司库", 共享中心: "财务共享", 数智化: "会计数智化", 业财一体化: "业财融合",
  可持续: "ESG/可持续", 内控: "内控/风险", 风险: "内控/风险", 报表: "报表/披露", 披露: "报表/披露",
};

/** 网页前端展示的标签名：把内部斜杠写法换成自然短词，null 表示不对读者展示（存储、接口与后台仍保留原标签）。 */
export const TAG_DISPLAY: Readonly<Record<string, string | null>> = {
  "准则/制度": "制度",
  "案例/复盘": "案例",
  "解读/观点": "解读",
  "数据/统计": "数据",
  "标准/指引": "指引",
  "会议/活动": "活动",
  "人事/机构": "机构",
  "资金/司库": "资金与司库",
  "预算/成本": "预算与成本",
  "内控/风险": "内控与风险",
  "报表/披露": "报表与披露",
  "ESG/可持续": "ESG 与可持续",
  "其他": null,
};

// ── 机构与主体 ──────────────────────────────────────────────────────────────────────────

/**
 * 机构主题：id → 显示名、卡片上显示的标签（null 表示只用 entity:<id> 归类）、别名。
 * aliases 给结构抽取模型看；orgNames 是这家机构发消息时开头用的组织名，
 * 在它自己的主题页上读者知道说的是谁，可以省去；otherNames 是机构的其他称呼（官方账号名、简称）；
 * ownerOnly 表示只用于信源官方身份与主体名识别，不拼入结构抽取提示词（避免改变提示词哈希或膨胀 subjects 词表）。
 * 所有这些名字都用来认出说的是哪家机构，比如把事实的主体对到发布方。
 */
export const ENTITIES: Record<string, { name: string; displayTag: string | null; aliases: string[]; orgNames?: string[]; otherNames?: string[]; ownerOnly?: true }> = {
  mof: { name: "财政部", displayTag: "财政部", aliases: ["财政部"], orgNames: ["财政部", "财政部会计司", "财政部资产管理司", "财政部监督评价局"], otherNames: ["中华人民共和国财政部"] },
  cicpa: { name: "中国注册会计师协会", displayTag: "中注协", aliases: ["中注协", "中国注册会计师协会"], orgNames: ["中国注册会计师协会", "中注协"], otherNames: ["注协"] },
  csrc: { name: "中国证监会", displayTag: "证监会", aliases: ["证监会", "中国证监会"], orgNames: ["中国证监会", "证监会"], otherNames: ["中国证券监督管理委员会"] },
  sasac: { name: "国务院国资委", displayTag: "国资委", aliases: ["国资委", "国务院国资委"], orgNames: ["国务院国资委", "国资委"], otherNames: ["国务院国有资产监督管理委员会"] },
  sta: { name: "国家税务总局", displayTag: "税务总局", aliases: ["国家税务总局", "税务总局"], orgNames: ["国家税务总局", "税务总局"] },
  nai: { name: "北京国家会计学院", displayTag: "北京国家会计学院", aliases: ["北京国家会计学院", "国家会计学院", "NAI"], orgNames: ["北京国家会计学院"], otherNames: ["北京国家会计学院（财政部直属）"] },
  sai: { name: "上海国家会计学院", displayTag: "上海国家会计学院", aliases: ["上海国家会计学院", "SNAI"], orgNames: ["上海国家会计学院"] },
  xai: { name: "厦门国家会计学院", displayTag: null, ownerOnly: true, aliases: ["厦门国家会计学院", "XAI"], orgNames: ["厦门国家会计学院"] },
  ztccloud: { name: "中兴新云", displayTag: "中兴新云", aliases: ["中兴新云", "中兴新云服务有限公司", "ZTC"], orgNames: ["中兴新云", "中兴新云服务有限公司"], otherNames: ["中兴新云财务云"] },
  yonyou: { name: "用友", displayTag: "用友", aliases: ["用友", "用友网络", "Yonyou"], orgNames: ["用友", "用友网络", "用友集团"], otherNames: ["用友BIP", "用友云"] },
  kingdee: { name: "金蝶", displayTag: "金蝶", aliases: ["金蝶", "金蝶国际", "Kingdee"], orgNames: ["金蝶", "金蝶国际", "金蝶软件"], otherNames: ["金蝶云", "金蝶云·苍穹"] },
  inspur: { name: "浪潮", displayTag: null, ownerOnly: true, aliases: ["浪潮", "浪潮集团", "浪潮数字企业"], orgNames: ["浪潮", "浪潮集团", "浪潮数字企业"] },
  kpmg: { name: "毕马威", displayTag: "毕马威", aliases: ["毕马威", "KPMG"], orgNames: ["毕马威", "毕马威中国", "KPMG"], otherNames: ["毕马威华振"] },
  deloitte: { name: "德勤", displayTag: "德勤", aliases: ["德勤", "Deloitte"], orgNames: ["德勤", "德勤中国", "Deloitte"] },
  pwc: { name: "普华永道", displayTag: "普华永道", aliases: ["普华永道", "PwC"], orgNames: ["普华永道", "普华永道中国", "PwC"] },
  ey: { name: "安永", displayTag: "安永", aliases: ["安永", "EY"], orgNames: ["安永", "安永中国", "EY"] },
};

// 厂商的产品线名。别的主体上榜时，第三方报道要在标题或原题里独立提到该产品，才能留下这家厂商的标签。
export const PRODUCT_TOPICS: Record<string, string[]> = {
  ztccloud: ["中兴新云财务云"],
  yonyou: ["用友BIP", "用友云"],
  kingdee: ["金蝶云", "金蝶云·苍穹"],
  inspur: ["浪潮GS Cloud", "浪潮数字企业"],
};

// 英文等补充称呼只用于主题浏览与身份识别，不拼入结构抽取提示词。
export const TOPIC_IDENTITIES: Record<string, string[]> = {
  mof: ["Ministry of Finance"],
  cicpa: ["Chinese Institute of Certified Public Accountants", "CICPA"],
  csrc: ["China Securities Regulatory Commission", "CSRC"],
  sasac: ["SASAC", "State-owned Assets Supervision and Administration Commission"],
  sta: ["State Taxation Administration", "STA"],
  nai: ["Beijing National Accounting Institute", "BNAI"],
  sai: ["Shanghai National Accounting Institute", "SNAI"],
  xai: ["Xiamen National Accounting Institute", "XNAI"],
  ztccloud: ["Zhongxing Xinyun", "ZTC Cloud"],
  yonyou: ["Yonyou"],
  kingdee: ["Kingdee"],
  inspur: ["Inspur"],
  kpmg: ["KPMG"],
  deloitte: ["Deloitte"],
  pwc: ["PwC"],
  ey: ["EY"],
};

/**
 * 身份词典：摘要和标题里出现的机构，必须在原文里也出现过，否则退回原标题、丢掉摘要（防止模型张冠李戴）。
 * 行业没有这个问题时可以留空数组。
 */
export const IDENTITY_LEXICON: ReadonlyArray<{ id: string; name: string; patterns: RegExp[] }> = [
  { id: "mof", name: "财政部", patterns: [/财政部|中华人民共和国财政部|Ministry of Finance|\bMOF\b/i] },
  { id: "cicpa", name: "中国注册会计师协会", patterns: [/中注协|中国注册会计师协会|\bCICPA\b|Chinese Institute of Certified Public Accountants/i] },
  { id: "csrc", name: "中国证监会", patterns: [/证监会|中国证券监督管理委员会|\bCSRC\b|China Securities Regulatory Commission/i] },
  { id: "sasac", name: "国务院国资委", patterns: [/国资委|国务院国有资产监督管理委员会|\bSASAC\b|State-owned Assets Supervision and Administration Commission/i] },
  { id: "sta", name: "国家税务总局", patterns: [/国家税务总局|税务总局|State Taxation Administration/i] },
  { id: "nai", name: "北京国家会计学院", patterns: [/北京国家会计学院|Beijing National Accounting Institute|\bBNAI\b/i] },
  { id: "sai", name: "上海国家会计学院", patterns: [/上海国家会计学院|Shanghai National Accounting Institute|\bSNAI\b/i] },
  { id: "xai", name: "厦门国家会计学院", patterns: [/厦门国家会计学院|Xiamen National Accounting Institute|\bXNAI\b/i] },
  { id: "ztccloud", name: "中兴新云", patterns: [/中兴新云|Zhongxing Xinyun/i] },
  { id: "yonyou", name: "用友", patterns: [/用友|\bYonyou\b/i] },
  { id: "kingdee", name: "金蝶", patterns: [/金蝶|\bKingdee\b/i] },
  { id: "inspur", name: "浪潮", patterns: [/浪潮(?:集团|数字企业|软件|信息)?|\bInspur\b/i] },
  { id: "kpmg", name: "毕马威", patterns: [/毕马威|\bKPMG\b/i] },
  { id: "deloitte", name: "德勤", patterns: [/德勤|\bDeloitte\b/i] },
  { id: "pwc", name: "普华永道", patterns: [/普华永道|\bPwC\b/i] },
  { id: "ey", name: "安永", patterns: [/安永|\bEY\b/] },
];

/** 这些域名上的文章，发布方就是对应的机构（托管平台不算）。 */
export const PUBLISHER_DOMAINS: ReadonlyArray<{ entityId: string; domains: readonly string[] }> = [
  { entityId: "nai", domains: ["nai.edu.cn"] },
  { entityId: "ztccloud", domains: ["ztccloud.com.cn"] },
  { entityId: "mof", domains: ["mof.gov.cn"] },
  { entityId: "cicpa", domains: ["cicpa.org.cn"] },
  { entityId: "csrc", domains: ["csrc.gov.cn"] },
  { entityId: "sasac", domains: ["sasac.gov.cn"] },
  { entityId: "sta", domains: ["chinatax.gov.cn"] },
  { entityId: "sai", domains: ["snai.edu.cn"] },
  { entityId: "xai", domains: ["xnai.edu.cn"] },
];

/** 原文里的这些写法也算提到了对应机构。 */
export const IDENTITY_CONTEXT_ALIASES: ReadonlyArray<{ entityId: string; pattern: RegExp }> = [
  { entityId: "mof", pattern: /财政部(?:会计司|资产管理司|监督评价局|经济建设司|社会保障司)/ },
  { entityId: "cicpa", pattern: /中国注册会计师协会(?:第七届理事会|秘书处)?/ },
];

/**
 * 行业事件聚簇词表（注入共享引擎 packages/backend/src/events/signature.ts）。
 * 保持零 @aihot/* 反向依赖（@aihot/contracts 依赖 @aihot/industry），换行业时仅改此处配置即可。
 */
export const GROUPING_PACK = {
  entities: [
    { id: "mof", pattern: /财政部|mof\b|财会〔\d{4}〕\d+号/i },
    { id: "cicpa", pattern: /中注协|中国注册会计师协会|cicpa/i },
    { id: "csrc", pattern: /证监会|中国证监会|csrc/i },
    { id: "sasac", pattern: /国资委|国务院国资委|sasac/i },
    { id: "sta", pattern: /国家税务总局|税务总局|chinatax/i },
    { id: "nai", pattern: /北京国家会计学院|国家会计学院(?![上厦])/i },
    { id: "sai", pattern: /上海国家会计学院|\bsnai\b/i },
    { id: "xai", pattern: /厦门国家会计学院|xnai/i },
    { id: "ztccloud", pattern: /中兴新云|ztccloud/i },
    { id: "yonyou", pattern: /用友|yonyou/i },
    { id: "kingdee", pattern: /金蝶|kingdee/i },
    { id: "inspur", pattern: /浪潮(?:集团|数字企业)?/i },
    { id: "kpmg", pattern: /毕马威|\bkpmg\b/i },
    { id: "deloitte", pattern: /德勤|\bdeloitte\b/i },
    { id: "pwc", pattern: /普华永道|\bpwc\b/i },
    { id: "ey", pattern: /安永|\bey\b/ },
    { id: "cafresearch", pattern: /中国财政科学研究院|财科院/i },
  ],
  productFamilies: [
    "财务共享(?:服务中心)?",
    "司库",
    "业财(?:一体化|融合)",
    "会计数智化",
    "财务云",
    "用友BIP",
    "金蝶云(?:·苍穹|苍穹)?",
  ],
  familyAliases: {},
  ambiguousBareFamilies: [],
  hostSurfaces: [
    /\b(?:财务共享中心|司库系统|预算管理系统|费控系统|电子会计档案)\b/g,
  ],
  benchmarks: [
    { id: "mof-doc", pattern: /财会〔\d{4}〕\d+号/ },
    { id: "order-46", pattern: /46\s*号令/ },
    { id: "accounting-talent-plan", pattern: /会计人才体系建设实施方案/ },
    { id: "digital-accounting-guidance", pattern: /关于加快推进会计数智化工作的指导意见/ },
  ],
  researchOrgs: ["财政部", "中国注册会计师协会", "北京国家会计学院", "上海国家会计学院", "厦门国家会计学院", "中国财政科学研究院", "中兴新云", "审计署"],
  rollingUrlPrefixes: [
    "https://www.nai.edu.cn/gyxy/xydt/xyxw.htm",
    "https://www.ztccloud.com.cn/insights/updates.html",
  ],
} as const satisfies {
  readonly entities: ReadonlyArray<{ readonly id: string; readonly pattern: RegExp }>;
  readonly productFamilies: readonly string[];
  readonly familyAliases?: Readonly<Record<string, string>>;
  readonly ambiguousBareFamilies?: readonly string[];
  readonly hostSurfaces: readonly RegExp[];
  readonly benchmarks: ReadonlyArray<{ readonly id: string; readonly pattern: RegExp }>;
  readonly researchOrgs: readonly string[];
  readonly rollingUrlPrefixes: readonly string[];
};
