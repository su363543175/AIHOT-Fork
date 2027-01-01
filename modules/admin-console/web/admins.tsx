// Admin accounts page: lists database-backed administrator accounts, creates new accounts and
// changes any account's password. Password hashes never leave the backend.
import { useState, type FormEvent } from "react";
import { data as routeData, useLoaderData, useRevalidator } from "react-router";
import { adminPageGet, GRAY_HEADERS } from "../../../apps/web/app/lib/admin.server.ts";
import { pageMeta } from "../../../apps/web/app/lib/seo.ts";
import type { AdminAccount, AdminsView } from "../shared/contracts.ts";
import { AdminApiError, apiWrite } from "./api.ts";
import {
  AdminErrorBoundary, Button, Card, Field, fmtTime, Input, LogoutButton, Notice, PageHeader, Pill,
} from "./ui.tsx";

export function meta() {
  return pageMeta({ locale: "zh", title: "管理员", path: "/admin/admins", noindex: true, nofollow: true });
}

export const headers = () => ({ ...GRAY_HEADERS, "X-Robots-Tag": "noindex, nofollow" });

export function ErrorBoundary() {
  return <AdminErrorBoundary />;
}

interface AdminsLoaderData {
  view: AdminsView;
}

export async function loader({ request }: { request: Request }) {
  const view = await adminPageGet<AdminsView>(request, "/api/modules/admin-console/admins");
  return routeData({ view } satisfies AdminsLoaderData, { headers: GRAY_HEADERS });
}

function creatorLabel(createdBy: string): string {
  return createdBy === "env" ? "初始导入（.env）" : createdBy;
}

export default function AdminsPage() {
  const { view } = useLoaderData() as AdminsLoaderData;
  const revalidator = useRevalidator();

  const [newUsername, setNewUsername] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newPasswordConfirm, setNewPasswordConfirm] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function showFailure(caught: unknown) {
    if (caught instanceof AdminApiError && caught.status === 401) {
      window.location.assign("/admin/login");
      return;
    }
    setError(caught instanceof Error ? caught.message : "请求失败，请稍后再试；已填内容不会丢失");
  }

  async function createAccount(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);
    if (newPassword.length < 8) {
      setError("密码至少 8 位");
      return;
    }
    if (newPassword !== newPasswordConfirm) {
      setError("两次输入的密码不一致");
      return;
    }
    setBusy("create");
    try {
      const result = await apiWrite<{ admin: AdminAccount }>("POST", "/admins", {
        username: newUsername.trim(),
        password: newPassword,
      });
      setNewUsername("");
      setNewPassword("");
      setNewPasswordConfirm("");
      setNotice(`已新增管理员账号 ${result.admin.username}，请妥善保存密码。`);
      void revalidator.revalidate();
    } catch (caught) {
      showFailure(caught);
    } finally {
      setBusy(null);
    }
  }

  function startEditing(username: string) {
    setEditing(username);
    setPassword("");
    setPasswordConfirm("");
    setError(null);
    setNotice(null);
  }

  function cancelEditing() {
    setEditing(null);
    setPassword("");
    setPasswordConfirm("");
  }

  async function submitPassword(event: FormEvent, username: string) {
    event.preventDefault();
    if (busy) return;
    setError(null);
    setNotice(null);
    if (password.length < 8) {
      setError("密码至少 8 位");
      return;
    }
    if (password !== passwordConfirm) {
      setError("两次输入的密码不一致");
      return;
    }
    setBusy(`password:${username}`);
    try {
      await apiWrite<{ ok: boolean; username: string }>("POST", `/admins/${encodeURIComponent(username)}/password`, { password });
      cancelEditing();
      setNotice(username === view.current
        ? `已修改当前账号 ${username} 的密码；其他旧会话已失效，当前页面保持登录。`
        : `已修改 ${username} 的密码；该账号的旧会话已失效。`);
      void revalidator.revalidate();
    } catch (caught) {
      showFailure(caught);
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader
        title="管理员"
        description="管理员账号保存在数据库，密码只保存加盐哈希。任何管理员都可以新增账号和修改任意账号的密码；修改密码后，该账号的旧会话立即失效。"
        actions={<LogoutButton />}
      />

      {error && <div className="mb-4"><Notice tone="error">{error}</Notice></div>}
      {notice && <div className="mb-4"><Notice tone="ok">{notice}</Notice></div>}

      <Card title="新增管理员账号" description="用户名 3–40 位，以字母或数字开头，可包含点、下划线或短横线；密码至少 8 位。" className="mb-4">
        <form onSubmit={createAccount} className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label="用户名">
            <Input
              name="username"
              autoComplete="off"
              required
              minLength={3}
              maxLength={40}
              pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,39}"
              title="用户名需为 3–40 位，以字母或数字开头，只能包含字母、数字、点、下划线或短横线"
              value={newUsername}
              onChange={(event) => setNewUsername(event.target.value)}
            />
          </Field>
          <Field label="密码">
            <Input
              name="password"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={200}
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
          </Field>
          <Field label="确认密码">
            <Input
              name="password-confirm"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={200}
              value={newPasswordConfirm}
              onChange={(event) => setNewPasswordConfirm(event.target.value)}
            />
          </Field>
          <div className="sm:col-span-3">
            <Button type="submit" variant="primary" busy={busy === "create"} disabled={busy !== null}>新增管理员</Button>
          </div>
        </form>
      </Card>

      <Card className="overflow-hidden p-0 lg:p-0">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-left text-ui-label">
            <thead className="bg-bg-sunk/60 text-ui-caption-lg text-ink-3">
              <tr>
                <th className="whitespace-nowrap px-3 py-2.5 font-medium">用户名</th>
                <th className="whitespace-nowrap px-3 py-2.5 font-medium">创建者</th>
                <th className="whitespace-nowrap px-3 py-2.5 font-medium">创建时间</th>
                <th className="whitespace-nowrap px-3 py-2.5 font-medium">最近修改</th>
                <th className="whitespace-nowrap px-3 py-2.5 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {view.admins.map((admin) => (
                <AccountRows
                  key={admin.username}
                  admin={admin}
                  current={admin.username === view.current}
                  editing={editing === admin.username}
                  password={password}
                  passwordConfirm={passwordConfirm}
                  busy={busy === `password:${admin.username}`}
                  anyBusy={busy !== null}
                  onPassword={setPassword}
                  onPasswordConfirm={setPasswordConfirm}
                  onStart={() => startEditing(admin.username)}
                  onCancel={cancelEditing}
                  onSubmit={(event) => submitPassword(event, admin.username)}
                />
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

function AccountRows({
  admin,
  current,
  editing,
  password,
  passwordConfirm,
  busy,
  anyBusy,
  onPassword,
  onPasswordConfirm,
  onStart,
  onCancel,
  onSubmit,
}: {
  admin: AdminAccount;
  current: boolean;
  editing: boolean;
  password: string;
  passwordConfirm: string;
  busy: boolean;
  anyBusy: boolean;
  onPassword: (value: string) => void;
  onPasswordConfirm: (value: string) => void;
  onStart: () => void;
  onCancel: () => void;
  onSubmit: (event: FormEvent) => void;
}) {
  return (
    <>
      <tr className="border-t border-line align-top">
        <td className="px-3 py-2.5">
          <span className="font-medium text-ink">{admin.username}</span>
          {current && <span className="ml-2"><Pill tone="accent">当前登录</Pill></span>}
        </td>
        <td className="whitespace-nowrap px-3 py-2.5 text-ink-3">{creatorLabel(admin.createdBy)}</td>
        <td className="whitespace-nowrap px-3 py-2.5 text-ink-3">{fmtTime(admin.createdAt)}</td>
        <td className="whitespace-nowrap px-3 py-2.5 text-ink-3">{fmtTime(admin.updatedAt)}</td>
        <td className="whitespace-nowrap px-3 py-2.5">
          <Button size="sm" onClick={onStart} disabled={anyBusy || editing}>修改密码</Button>
        </td>
      </tr>
      {editing && (
        <tr className="border-t border-line bg-bg-sunk/30">
          <td colSpan={5} className="px-3 py-3">
            <form onSubmit={onSubmit} className="flex flex-wrap items-end gap-3">
              <Field label={`${admin.username} 的新密码`}>
                <Input
                  name="new-password"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  maxLength={200}
                  value={password}
                  onChange={(event) => onPassword(event.target.value)}
                  autoFocus
                />
              </Field>
              <Field label="确认新密码">
                <Input
                  name="new-password-confirm"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={8}
                  maxLength={200}
                  value={passwordConfirm}
                  onChange={(event) => onPasswordConfirm(event.target.value)}
                />
              </Field>
              <div className="flex items-center gap-2">
                <Button type="submit" variant="primary" size="sm" busy={busy} disabled={anyBusy && !busy}>保存新密码</Button>
                <Button size="sm" onClick={onCancel} disabled={busy}>取消</Button>
              </div>
            </form>
            {current && (
              <p className="mt-2 text-ui-caption-lg leading-relaxed text-ink-4">
                修改当前登录账号的密码后，其他设备上的旧会话会失效，当前页面会保持登录。
              </p>
            )}
          </td>
        </tr>
      )}
    </>
  );
}
