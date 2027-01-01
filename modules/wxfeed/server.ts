// wxfeed 模块的后端插口：定时采集（worker cron）、后台对单个信源的"立即抓取"，
// 以及信源表单用的公众号解析接口（管理员鉴权见 lib/http.ts）。
import { defineServerModule } from "@aihot/backend/modules";
import { collectWxfeedSources, fetchWxfeedSourceNow, wxfeedScheduleDue } from "./lib/collect.ts";
import { registerWxfeed } from "./lib/http.ts";

export const wxfeedServer = defineServerModule({
  name: "wxfeed",
  http: registerWxfeed,
  schedules: [
    {
      name: "wxfeed.collect",
      cron: "*/20 * * * *",
      run: () => collectWxfeedSources(),
      when: wxfeedScheduleDue,
      hasWork: (result) => {
        const run = result as { created?: number; authError?: unknown };
        return Number(run?.created ?? 0) > 0 || run?.authError !== undefined;
      },
    },
  ],
  // mp_account 信源由本模块采集：接管后台的"立即抓取"（引擎本来就不调度这个类型）。
  sourceKinds: {
    mp_account: {
      fetchNow: (source) => fetchWxfeedSourceNow(source),
    },
  },
});
