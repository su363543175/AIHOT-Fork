// Standalone sign-in page (ModulePage.bare): outside the admin shell, server-rendered with no index,
// posting the credentials to the module's own login route and then entering the back office.
import { useState, type FormEvent } from "react";
import { useLocation } from "react-router";
import { SITE } from "../../../site/site.ts";
import { RingMark } from "../../../site/brand/Logo.tsx";
import { GRAY_HEADERS } from "../../../apps/web/app/lib/admin.server.ts";
import { Link } from "../../../apps/web/app/lib/link.tsx";
import { pageMeta } from "../../../apps/web/app/lib/seo.ts";
import { AdminApiError, apiWrite } from "./api.ts";
import { Button, Field, Input, Notice } from "./ui.tsx";

export function meta() {
  return pageMeta({ locale: "zh", title: "管理员登录", description: "管理员登录页", path: "/admin/login", noindex: true, nofollow: true });
}

export const headers = () => ({ ...GRAY_HEADERS, "X-Robots-Tag": "noindex, nofollow" });

/** Only admin paths are valid return targets after sign-in. */
function nextPath(search: string): string {
  const next = new URLSearchParams(search).get("next");
  if (next && next.startsWith("/admin/") && !next.startsWith("/admin/login") && !next.startsWith("//")) return next;
  return "/admin/sources";
}

export default function AdminLoginPage() {
  const { search } = useLocation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; status: number } | null>(null);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiWrite<{ name: string }>("POST", "/auth/login", { username, password });
      window.location.assign(nextPath(search));
    } catch (err) {
      const status = err instanceof AdminApiError ? err.status : 0;
      setError({ status, message: err instanceof Error ? err.message : "登录失败" });
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-bg px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <RingMark className="size-9 text-accent" />
          <div className="text-ui-heading font-bold tracking-tight text-ink">{SITE.name}</div>
          <div className="text-ui-label text-ink-3">管理员登录</div>
        </div>
        <form onSubmit={onSubmit} className="card space-y-4 p-5">
          {error && (
            <Notice tone="error">
              <ErrorLines error={error} />
            </Notice>
          )}
          <Field label="账号">
            <Input
              name="username"
              autoComplete="username"
              autoFocus
              required
              maxLength={120}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
            />
          </Field>
          <Field label="密码">
            <Input
              name="password"
              type="password"
              autoComplete="current-password"
              required
              maxLength={500}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
          <Button type="submit" variant="primary" size="lg" busy={busy} className="w-full">
            登录
          </Button>
          <p className="text-ui-caption-lg leading-relaxed text-ink-4">
            管理员账号保存在数据库。首次部署由部署者在 <code className="mono">.env</code> 配置
            <code className="mono"> ADMIN_USERNAME</code>、<code className="mono">ADMIN_PASSWORD_HASH</code> 作为初始账号，首次登录时导入；
            登录后可在后台“管理员”页新增账号和修改密码。
          </p>
        </form>
        <div className="mt-4 text-center">
          <Link to="/" className="text-ui-label text-ink-3 hover:text-ink">回到 {SITE.name}</Link>
        </div>
      </div>
    </div>
  );
}

function ErrorLines({ error }: { error: { message: string; status: number } }) {
  return (
    <>
      <span className="block">{error.message}</span>
      {error.status === 503 && !/管理员账号|管理员凭据/.test(error.message) && (
        <span className="mt-1 block text-ui-caption-lg">请稍后再试；已填内容不会丢失。</span>
      )}
      {error.status === 503 && /管理员账号|管理员凭据/.test(error.message) && (
        <span className="mt-1 block text-ui-caption-lg">部署者需先在 <code className="mono">.env</code> 设置
          <code className="mono"> ADMIN_USERNAME</code> 与 <code className="mono">ADMIN_PASSWORD_HASH</code>（可运行
          <code className="mono">node scripts/init-env.ts</code> 生成初始配置）后重启 API；首次登录会把初始账号导入数据库。</span>
      )}
      {error.status === 429 && <span className="mt-1 block text-ui-caption-lg">请等待一段时间后再试。</span>}
    </>
  );
}
