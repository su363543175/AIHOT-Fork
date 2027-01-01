// Shared admin-console UI pieces built on the site's existing tokens and controls.
import { useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { isRouteErrorResponse, useRouteError } from "react-router";
import { beijingDate, beijingTime } from "@aihot/contracts/time";
import { buttonClass } from "../../../apps/web/app/components/ui/Controls.tsx";
import { Link } from "../../../apps/web/app/lib/link.tsx";
import { apiWrite } from "./api.ts";

export function fmtTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${beijingDate(date)} ${beijingTime(date)}`;
}

export function PageHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-ui-heading font-bold text-ink">{title}</h1>
        {description && <p className="mt-1 text-ui-label leading-relaxed text-ink-3">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Card({ title, description, actions, children, className = "" }: { title?: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card p-4 lg:p-5 ${className}`}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            {title && <h2 className="text-ui-body font-semibold text-ink">{title}</h2>}
            {description && <p className="mt-1 text-ui-caption-lg leading-relaxed text-ink-4">{description}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Notice({ tone = "info", children, action }: { tone?: "info" | "ok" | "warn" | "error"; children: ReactNode; action?: ReactNode }) {
  const styles = {
    info: "border-accent/25 bg-accent-soft text-accent",
    ok: "border-ok/25 bg-ok-soft text-ok",
    warn: "border-amber/25 bg-amber-soft text-amber-ink",
    error: "border-hot/25 bg-hot-soft text-hot",
  }[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`flex flex-wrap items-center justify-between gap-2 rounded-control border px-3 py-2.5 text-ui-label leading-relaxed ${styles}`}>
      <div className="min-w-0 flex-1">{children}</div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export const inputClass = "h-11 w-full rounded-control border border-line-strong bg-surface px-3 text-ui-body-sm text-ink outline-none transition-colors placeholder:text-ink-4 focus:border-accent disabled:opacity-60 lg:h-10";
export const textareaClass = "min-h-[140px] w-full rounded-control border border-line-strong bg-surface px-3 py-2.5 font-mono text-ui-caption-lg leading-relaxed text-ink outline-none transition-colors placeholder:text-ink-4 focus:border-accent";

export function Input({ className = "", ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={`${inputClass} ${className}`} {...rest} />;
}

export function Textarea({ className = "", ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={`${textareaClass} ${className}`} {...rest} />;
}

export function Select({ className = "", children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={`${inputClass} cursor-pointer ${className}`} {...rest}>{children}</select>;
}

export function Field({ label, hint, error, children }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-ui-label font-medium text-ink-2">{label}</span>
      {children}
      {hint && !error && <span className="mt-1 block text-ui-caption leading-relaxed text-ink-4">{hint}</span>}
      {error && <span className="mt-1 block text-ui-caption leading-relaxed text-hot">{error}</span>}
    </label>
  );
}

export function Button({ variant = "secondary", size = "md", busy = false, className = "", children, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary"; size?: "sm" | "md" | "lg"; busy?: boolean }) {
  return (
    <button type="button" disabled={disabled || busy} className={`${buttonClass(variant, size)} ${className}`} {...rest}>
      {busy ? "处理中…" : children}
    </button>
  );
}

export function Pill({ tone = "neutral", children }: { tone?: "accent" | "ok" | "warn" | "error" | "neutral"; children: ReactNode }) {
  const styles = {
    accent: "bg-accent-soft text-accent",
    ok: "bg-ok-soft text-ok",
    warn: "bg-amber-soft text-amber-ink",
    error: "bg-hot-soft text-hot",
    neutral: "bg-bg-sunk text-ink-3 border border-line-soft",
  }[tone];
  return <span className={`inline-flex h-[20px] shrink-0 items-center gap-1 rounded-full px-2 text-ui-caption-sm font-medium leading-none ${styles}`}>{children}</span>;
}

export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (next: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="inline-flex min-h-11 items-center gap-2 disabled:opacity-50"
    >
      <span className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${checked ? "bg-accent" : "bg-line-strong"}`}>
        <span className={`inline-block size-4 rounded-full bg-surface shadow transition-transform ${checked ? "translate-x-[26px]" : "translate-x-[3px]"}`} />
      </span>
      <span className="text-ui-label text-ink-2">{checked ? "开" : "关"}</span>
    </button>
  );
}

export function ErrorText({ error }: { error: unknown }) {
  if (!error) return null;
  if (error instanceof Error) return <span>{error.message}</span>;
  return <span>{String(error)}</span>;
}

/** Ends the admin session and returns to the standalone sign-in page. */
export function LogoutButton() {
  const [busy, setBusy] = useState(false);
  async function onLogout() {
    if (busy) return;
    setBusy(true);
    try {
      await apiWrite("POST", "/auth/logout");
    } catch {
      // The session may already be gone; the sign-in page shows the current state.
    }
    window.location.assign("/admin/login");
  }
  return <Button size="sm" busy={busy} onClick={onLogout}>退出登录</Button>;
}

/** Route error boundary for the admin pages: explains unavailable database/file states clearly. */
export function AdminErrorBoundary() {
  const error = useRouteError();
  const status = isRouteErrorResponse(error) ? error.status : 500;
  const detail = isRouteErrorResponse(error)
    ? (typeof error.data === "object" && error.data && "message" in error.data ? String((error.data as { message?: unknown }).message ?? "") : "")
    : error instanceof Error ? error.message : "";
  const message = status === 404 ? "找不到这个页面，或者需要重新登录。" : status === 503 ? "后台暂时不可用：数据库连接或配置存储不可用。" : "页面加载失败。";
  return (
    <div className="mx-auto max-w-lg py-16 text-center">
      <div className="mono text-ui-caption text-ink-4">{status}</div>
      <h1 className="mt-1.5 text-ui-heading font-bold text-ink">{message}</h1>
      <p className="mt-2 text-ui-label-lg leading-relaxed text-ink-3">
        {status === 503 ? "请检查数据库连接、凭据文件和挂载的 .env 是否可写；可以手动修改 .env 后重启 API 和 worker。已填内容不会自动提交。" : detail || "链接可能有误，或者会话已过期。"}
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-2.5">
        <Link reloadDocument to="/admin/sources" className={buttonClass("primary")}>回到信源列表</Link>
        <Link reloadDocument to="/admin/login" className={buttonClass("secondary")}>重新登录</Link>
      </div>
    </div>
  );
}
