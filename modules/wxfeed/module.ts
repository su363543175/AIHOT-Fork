// wxfeed：站内微信公众号采集（微信读书通道）。后台在 admin-console 模块里（信源表单的
// 链接解析、运行时配置里的 Cookie）；本模块只带后端，没有自己的页面和接口。
import { defineModule } from "@aihot/contracts/modules";

export const wxfeedModule = defineModule({
  name: "wxfeed",
  apiPaths: [/^\/api\/modules\/wxfeed(?:\/|$)/],
});
