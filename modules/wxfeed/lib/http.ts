// wxfeed 的 HTTP 插口：后台"从文章链接解析公众号"。管理员校验走框架的 adminPagePrincipal
// （它咨询站点提供管理员身份的模块，本模块不依赖任何其他模块）。路由只读不写，响应私有。
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { adminPagePrincipal } from "@aihot/backend/admin/preview";
import { resolveWxAccount } from "./resolve.ts";

const ResolveBody = z.object({ url: z.string().min(10).max(2000) }).strict();

function privateJson(reply: FastifyReply, body: unknown) {
  reply.header("Cache-Control", "private, no-store").header("X-Robots-Tag", "noindex, nofollow");
  return reply.code(200).type("application/json; charset=utf-8").send(JSON.stringify(body));
}

export function registerWxfeed(app: FastifyInstance): void {
  app.post("/api/modules/wxfeed/resolve", async (req: FastifyRequest, reply: FastifyReply) => {
    const principal = await adminPagePrincipal(req.headers.cookie);
    if (!principal) {
      reply.header("Cache-Control", "private, no-store");
      return reply.code(401).type("application/problem+json; charset=utf-8")
        .send(JSON.stringify({ type: "/problems/unauthorized", title: "Unauthorized", status: 401, code: "unauthorized", detail: "需要管理员登录" }));
    }
    const body = ResolveBody.parse(req.body ?? {});
    return privateJson(reply, await resolveWxAccount(body.url));
  });
}
