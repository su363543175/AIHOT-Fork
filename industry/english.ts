// 英文版用的行业词：类别、标签、主题和机构的英文名。键是 taxonomy.ts、topics.json 里的中文写法或 key；
// 换行业时和它们一起改。网页英文页和英文的公开接口都读这里，没写到的词照原样显示；tests/industry-english.standalone.test.ts 检查都写到了。
import type { CATEGORIES } from "./taxonomy.ts";

type CategoryKey = (typeof CATEGORIES)[number]["key"];

/** 类别：筛选标签、分类 RSS 标题、日报栏目。 */
export const CATEGORY_EN: Record<CategoryKey, { label: string; feedLabel: string; section: string }> = {
  policy: { label: "Policy", feedLabel: "Accounting Policy & Standards", section: "Policy & standards" },
  research: { label: "Research", feedLabel: "Accounting Research", section: "Research" },
  practice: { label: "Practice", feedLabel: "Accounting Practice", section: "Practice & cases" },
  industry: { label: "Industry", feedLabel: "Accounting Industry News", section: "Industry news" },
  products: { label: "Tools", feedLabel: "Finance Tools & Products", section: "Tools & products" },
  opinion: { label: "Opinion", feedLabel: "Opinion & Analysis", section: "Opinion & analysis" },
};

/** 标签（含 TAG_DISPLAY 里给读者看的短词）。 */
export const TAG_EN: Record<string, string> = {
  政策发布: "Policy releases", "准则/制度": "Standards", 制度: "Standards", 研究成果: "Research", 实践经验: "Practice",
  "案例/复盘": "Case studies", 案例: "Case studies", 工具产品: "Tools & products", 行业动态: "Industry",
  "解读/观点": "Opinion", 解读: "Opinion", "数据/统计": "Data", 数据: "Data", "标准/指引": "Guidance", 指引: "Guidance",
  "会议/活动": "Events", 活动: "Events", "人事/机构": "People & institutions", 机构: "Institutions", 其他: "Other",
  财务会计: "Financial accounting", 管理会计: "Management accounting", 审计: "Audit", 税务: "Tax",
  "资金/司库": "Treasury", 资金与司库: "Treasury", 财务共享: "Shared services", 业财融合: "Business-finance integration",
  "预算/成本": "Budget & cost", 预算与成本: "Budget & cost", "内控/风险": "Internal control & risk", 内控与风险: "Internal control & risk",
  "报表/披露": "Reporting & disclosure", 报表与披露: "Reporting & disclosure", "ESG/可持续": "ESG & sustainability", ESG: "ESG",
  "ESG 与可持续": "ESG & sustainability", 会计数智化: "Digital accounting", "AI+财务": "AI in finance", 会计准则: "Accounting standards", 财务人才: "Finance talent",
  财政部: "Ministry of Finance", 中注协: "CICPA", 北京国家会计学院: "Beijing National Accounting Institute",
  上海国家会计学院: "Shanghai National Accounting Institute", 中兴新云: "Zhongxing Xinyun", 用友: "Yonyou", 金蝶: "Kingdee", 浪潮: "Inspur",
  毕马威: "KPMG", 德勤: "Deloitte", 普华永道: "PwC", 安永: "EY", 证监会: "CSRC", 国资委: "SASAC", 国家税务总局: "STA",
};

/** 主题（topics.json 的 slug）：名字和一句话介绍。 */
export const TOPIC_EN: Record<string, { name: string; definition: string }> = {
  mof: { name: "Ministry of Finance", definition: "Accounting standards, talent and digitalization policies, and public consultations from China's Ministry of Finance." },
  cicpa: { name: "CICPA", definition: "Auditing standards, practice quality inspections and industry governance from the Chinese Institute of CPAs." },
  csrc: { name: "CSRC", definition: "Disclosure rules, financial fraud enforcement and auditor supervision from the securities regulator." },
  sasac: { name: "SASAC", definition: "Financial controls, treasury systems, final accounts and audit rectification requirements for central SOEs." },
  sta: { name: "State Taxation Administration", definition: "Tax collection, e-invoicing, tax compliance and preferential tax policies." },
  nai: { name: "Beijing National Accounting Institute", definition: "News, think-tank research, forums and high-end finance training at BNAI." },
  sai: { name: "Shanghai National Accounting Institute", definition: "Research releases, forums and accounting talent programs at SNAI." },
  xai: { name: "Xiamen National Accounting Institute", definition: "Research releases, forums and accounting talent programs at XNAI." },
  ztccloud: { name: "Zhongxing Xinyun", definition: "Research, insights and practice in shared services, treasury, business-finance integration and AI in finance." },
  yonyou: { name: "Yonyou", definition: "Finance cloud, treasury and shared-services products and customer practices from Yonyou." },
  kingdee: { name: "Kingdee", definition: "Finance cloud, EPM, business-finance integration and AI finance assistant updates from Kingdee." },
  inspur: { name: "Inspur", definition: "Finance cloud, treasury and SOE digitalization products and customer practices from Inspur." },
  kpmg: { name: "KPMG", definition: "Accounting and audit research, regulatory commentary and industry views from KPMG." },
  deloitte: { name: "Deloitte", definition: "Finance transformation, tax and audit research and insights from Deloitte." },
  pwc: { name: "PwC", definition: "Accounting standards, audit regulation, tax and finance transformation research from PwC." },
  ey: { name: "EY", definition: "Accounting standards research, tax and risk management insights from EY." },
  "financial-accounting": { name: "Financial Accounting", definition: "Accounting treatment for revenue, assets, impairment, consolidation and financial statements." },
  "accounting-standards": { name: "Accounting Standards", definition: "Chinese accounting standards, public-sector standards, IFRS convergence and implementation issues." },
  "management-accounting": { name: "Management Accounting", definition: "Costing, business analysis, performance management and decision support." },
  audit: { name: "Audit", definition: "Statutory audit, internal audit, auditing standards, practice quality and audit digitalization." },
  tax: { name: "Tax", definition: "Tax reform, compliance, invoicing, incentives and tax risk management." },
  treasury: { name: "Treasury", definition: "Cash pooling, treasury systems, bank connectivity, cash flow and financing management." },
  "shared-services": { name: "Shared Services", definition: "Building and running finance shared-service centers, process redesign and e-archives." },
  "bp-integration": { name: "Business-Finance Integration", definition: "Connecting business and finance processes, finance business partners and project accounting." },
  "budget-cost": { name: "Budget & Cost", definition: "Master budgeting, cash budgets, cost control, project settlement and variance analysis." },
  "internal-control": { name: "Internal Control & Risk", definition: "Internal control, compliance, fraud prevention, audit rectification and accountability." },
  reporting: { name: "Reporting & Disclosure", definition: "Financial reporting, disclosure quality, statement analysis and regulatory inquiries." },
  esg: { name: "ESG & Sustainability", definition: "Sustainability disclosure, ESG reporting, carbon accounting and green finance." },
  "digital-accounting": { name: "Digital Accounting", definition: "Digital accounting policies, electronic vouchers, accounting system upgrades and data standards." },
  "ai-finance": { name: "AI in Finance", definition: "LLMs and agents in bookkeeping, reimbursement, reconciliation, audit and financial analysis." },
  "finance-talent": { name: "Finance Talent", definition: "Accounting talent systems, high-end training, professional exams and skills transformation." },
  "policy-releases": { name: "Policy Documents", definition: "Formal notices, implementation plans and consultation drafts from regulators." },
  standards: { name: "Standards & Rules", definition: "New and revised accounting standards, auditing standards and internal control rules." },
  research: { name: "Research", definition: "Papers, reports, white papers and survey data on accounting and finance." },
  practice: { name: "Practice", definition: "Reusable methods, checklists and hands-on lessons from finance teams." },
  "case-studies": { name: "Case Studies", definition: "Typical cases, project retrospectives and regulatory case breakdowns." },
  "product-updates": { name: "Tools & Products", definition: "New versions and features of finance software, shared-service and treasury platforms." },
  opinions: { name: "Opinion & Analysis", definition: "Expert interpretation, judgement and interviews on policy and industry trends." },
  "industry-news": { name: "Industry News", definition: "People moves, partnerships, forums, penalties and other industry events." },
  data: { name: "Data", definition: "Industry statistics, rankings, survey results and key indicator changes." },
};

/** 主题分组（topics.json 的 groups）。 */
export const TOPIC_GROUP_EN: Record<string, { name: string; blurb: string }> = {
  company: { name: "Institutions & Vendors", blurb: "Follow regulators, accounting institutes, industry bodies and finance software vendors" },
  field: { name: "Practice Areas", blurb: "Go deep by area: financial accounting, audit, tax, treasury, shared services…" },
  genre: { name: "Content Types", blurb: "Browse by kind: policy documents, research, practice, opinion…" },
};

/** 日报报头“N 项新政策”。 */
export const RELEASE_UNIT_EN = { one: "new policy", many: "new policies" };
