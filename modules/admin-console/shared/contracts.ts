// Response types shared by the admin console pages (the API returns JSON matching these).
export interface AdminAccount {
  username: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdminsView {
  current: string;
  admins: AdminAccount[];
}

export type EnvClass = "runtime" | "restart";
export type EnvType = "boolean" | "int" | "number" | "string" | "url" | "json" | "enum" | "hosts" | "urls" | "model" | "hex32";

export interface EnvItem {
  key: string;
  label: string;
  group: string;
  cls: EnvClass;
  type: EnvType;
  secret: boolean;
  default?: string;
  min?: number;
  max?: number;
  options?: string[];
  source: "database" | "file" | "env" | "credentials" | "default" | "unset";
  configured: boolean;
  value: string | null;
  fileValue: string | null;
  dbSet: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  loaded: Array<{ process: string; online: boolean; loaded: boolean; value: string | null }>;
}

export interface EnvProcess {
  name: string;
  online: boolean;
  pid: number;
  startedAt: string;
  heartbeatAt: string;
  loadedVersion: number;
}

export interface EnvView {
  version: number;
  masterKey: { configured: boolean; valid: boolean; error?: string };
  groups: Array<{ id: string; label: string; items: EnvItem[] }>;
  processes: EnvProcess[];
}

export interface EnvChange {
  key: string;
  secret: boolean;
  cls: EnvClass;
  change: "set" | "clear" | "modified" | "none";
  before?: string | null;
  after?: string | null;
}

export interface EnvHistoryRow {
  id: number;
  createdAt: string;
  actor: string;
  action: string;
  reason: string | null;
  targetId: number | null;
  changes: EnvChange[];
}

export interface EnvSaveResult {
  version: number;
  runtimeChanged: number;
  restartChanged: number;
  needsRestart: boolean;
  snapshotApplied: boolean;
}

export interface SourceMeta {
  kinds: Array<{ value: string; configKeys: string[] }>;
  replaceableKinds: string[];
  tiers: string[];
  modes: Array<{ value: string; label: string }>;
  selectionClasses: Array<{ key: string; label: string; threshold: number }>;
  uses: Array<{ key: string; label: string }>;
  defaults: { siteFulltext: boolean; jinaMinIntervalMinutes: number };
}

export interface SourceRow {
  id: string;
  name: string;
  kind: string;
  tier: string;
  selection_class: string | null;
  participation_mode: string;
  uses: string[];
  enabled: boolean;
  health: string;
  fail_count: number;
  interval_minutes: number;
  last_ok_at: string | null;
  last_fetch_at: string | null;
  last_error: string | null;
  first_party: boolean;
  next_fetch_at: string | null;
  items_7d: number;
  selected_30d: number;
}

export interface SourcesList {
  page: number;
  rows: SourceRow[];
  totals: { total: number; enabled: number; failing: number; degraded: number };
  useLabels: Record<string, string>;
}

export interface AdminSource {
  id: string;
  name: string;
  kind: string;
  config: Record<string, unknown>;
  tags: string[];
  owner_entity_id: string | null;
  tier: string;
  selection_class: string | null;
  participation_mode: string;
  uses: string[];
  signal_group_id: string | null;
  interval_minutes: number;
  site_fulltext: boolean;
  syndicate_fulltext: boolean;
  enabled: boolean;
  health: string;
  fail_count: number;
  last_fetch_at: string | null;
  last_ok_at: string | null;
  last_error: string | null;
  cursor: Record<string, unknown> | null;
  next_fetch_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SourceDetail {
  source: AdminSource;
  runs: Array<{
    id: number; started_at: string; finished_at: string | null; status: string; found_count: number | null; new_count: number | null; error: string | null;
    detail: { pages?: number; backlog?: number; dropped?: number } | null;
  }>;
  items: Array<{ id: string; title: string; url: string; discovered_at: string; published_at: string | null; processing_state: string; selected: boolean | null; visibility: string | null; title_zh: string | null }>;
  stats: { total: number; last7d: number; selected: number };
  history: Array<{ created_at: string; actor: string; action: string; reason: string | null; before: unknown; after: unknown }>;
  republish: Record<string, unknown> | null;
  useLabels: Record<string, string>;
}

export interface SourcePreview {
  ms: number;
  count: number;
  items: Array<{ title: string; url: string; publishedAt: string | null; excerpt: string }>;
}

export interface FetchResult {
  jobId: string | null;
  note: string;
}
