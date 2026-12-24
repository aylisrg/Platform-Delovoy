"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import Link from "next/link";
import Image from "next/image";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CreateUserForm } from "./create-user-form";
import { PermissionsModal } from "./permissions-modal";
import { ExcludeDialog } from "./exclude-dialog";
import { DeleteBlockedDialog } from "./delete-blocked-dialog";
import { ConfirmDialog, MessageDialog } from "./dialog-shell";
import { formatDate } from "@/lib/format";
import type { DeletionBlocker } from "@/modules/users/types";

type Role = "SUPERADMIN" | "ADMIN" | "MANAGER" | "USER";

interface User {
  id: string;
  name: string | null;
  email: string | null;
  role: Role;
  phone: string | null;
  image: string | null;
  telegramId: string | null;
  createdAt: string;
  notificationPreference: { notifyReleases: boolean } | null;
  authProviders?: string[];
}

const PROVIDER_BADGE: Record<string, { icon: string; color: string; label: string }> = {
  telegram: { icon: "TG", color: "bg-sky-100 text-sky-700", label: "Telegram" },
  yandex: { icon: "Ya", color: "bg-yellow-100 text-yellow-700", label: "Yandex" },
  credentials: { icon: "@", color: "bg-zinc-100 text-zinc-600", label: "Email" },
  google: { icon: "G", color: "bg-red-50 text-red-600", label: "Google" },
};

const roleVariant: Record<Role, "danger" | "warning" | "default"> = {
  SUPERADMIN: "danger",
  ADMIN: "danger",
  MANAGER: "warning",
  USER: "default",
};

const roleLabel: Record<Role, string> = {
  SUPERADMIN: "Суперадмин",
  ADMIN: "Администратор",
  MANAGER: "Менеджер",
  USER: "Пользователь",
};

const SEEDED_ROLE_WARNING =
  "Этот аккаунт назначен суперадмином в настройках сервера. При ближайшем обновлении платформы роль вернётся автоматически. Чтобы изменение осталось, сначала смените настройку сервера.";

type ApiErrorBody = {
  code?: string;
  message?: string;
  metadata?: { blockers?: DeletionBlocker[]; isTeamMember?: boolean };
};

const isStaff = (role: Role) => role !== "USER";

function AuthProviderBadges({ providers }: { providers?: string[] }) {
  if (!providers || providers.length === 0) return <span className="text-zinc-300">—</span>;
  return (
    <div className="flex gap-1 flex-wrap">
      {providers.map((p) => {
        const info = PROVIDER_BADGE[p];
        return (
          <span
            key={p}
            className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium ${info?.color || "bg-zinc-100 text-zinc-600"}`}
            title={info?.label || p}
          >
            {info?.icon || p}
          </span>
        );
      })}
    </div>
  );
}

export function UsersList({ filterRole }: { filterRole?: "team" | undefined }) {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const [editingRole, setEditingRole] = useState<string | null>(null);
  const [savingRole, setSavingRole] = useState<string | null>(null);
  const [permissionsUser, setPermissionsUser] = useState<User | null>(null);
  const [togglingRelease, setTogglingRelease] = useState<string | null>(null);
  const [resetPasswordUser, setResetPasswordUser] = useState<User | null>(null);
  const [excludeTarget, setExcludeTarget] = useState<{
    user: User;
    via: "exclude" | "role_change";
  } | null>(null);
  const [deleteConfirmUser, setDeleteConfirmUser] = useState<User | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteBlocked, setDeleteBlocked] = useState<{
    user: User;
    blockers: DeletionBlocker[];
    isTeamMember: boolean;
  } | null>(null);
  const [seededRoleChange, setSeededRoleChange] = useState<{
    user: User;
    role: Role;
    message: string;
  } | null>(null);
  const [seededRoleError, setSeededRoleError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ title: string; message: string } | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);
  const PAGE_SIZE = 50;

  // Only the latest request may update the list — typing and paging race.
  const requestSeq = useRef(0);

  const reload = useCallback(async () => {
    const seq = ++requestSeq.current;
    try {
      const params = new URLSearchParams();
      if (appliedSearch) params.set("search", appliedSearch);
      if (filterRole === "team") params.set("role", "team");
      params.set("limit", String(PAGE_SIZE));
      params.set("offset", String(page * PAGE_SIZE));
      const qs = params.toString();
      const res = await fetch(`/api/users${qs ? `?${qs}` : ""}`);
      const data = await res.json();
      if (seq !== requestSeq.current) return;
      if (data.success) {
        setUsers(data.data);
        if (data.meta?.total !== undefined) setTotal(data.meta.total);
        setLoadError(null);
      } else {
        setLoadError(data.error?.message ?? "Не удалось загрузить список");
      }
    } catch {
      if (seq === requestSeq.current) setLoadError("Не удалось загрузить список: нет связи с сервером");
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [filterRole, appliedSearch, page]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Debounced search
  useEffect(() => {
    if (search === appliedSearch) return;
    const timer = setTimeout(() => {
      setPage(0);
      setAppliedSearch(search);
    }, 300);
    return () => clearTimeout(timer);
  }, [search, appliedSearch]);

  async function patchRole(user: User, newRole: Role, confirmSeeded = false) {
    const res = await fetch(`/api/users/${user.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        confirmSeeded ? { role: newRole, confirmSeeded: true } : { role: newRole }
      ),
    });
    return (await res.json()) as { success: boolean; error?: ApiErrorBody };
  }

  async function handleRoleChange(user: User, newRole: Role) {
    if (newRole === user.role) {
      setEditingRole(null);
      return;
    }
    // «Пользователь» for a team member = «Исключить из команды» (AC-A2.1).
    if (newRole === "USER" && isStaff(user.role)) {
      setEditingRole(null);
      setExcludeTarget({ user, via: "role_change" });
      return;
    }
    setSavingRole(user.id);
    try {
      const data = await patchRole(user, newRole);
      if (data.success) {
        setUsers((prev) =>
          prev.map((u) => (u.id === user.id ? { ...u, role: newRole } : u))
        );
        setEditingRole(null);
      } else if (data.error?.code === "SEEDED_SUPERADMIN_CONFIRM_REQUIRED") {
        setSeededRoleError(null);
        setSeededRoleChange({ user, role: newRole, message: SEEDED_ROLE_WARNING });
      } else {
        setNotice({
          title: "Роль не изменена",
          message: data.error?.message || "Ошибка изменения роли",
        });
      }
    } catch {
      setNotice({ title: "Роль не изменена", message: "Ошибка сети" });
    } finally {
      setSavingRole(null);
    }
  }

  async function confirmSeededRoleChange() {
    if (!seededRoleChange) return;
    const { user, role } = seededRoleChange;
    setSavingRole(user.id);
    setSeededRoleError(null);
    try {
      const data = await patchRole(user, role, true);
      if (data.success) {
        setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, role } : u)));
        setEditingRole(null);
        setSeededRoleChange(null);
      } else {
        setSeededRoleError(data.error?.message || "Ошибка изменения роли");
      }
    } catch {
      setSeededRoleError("Ошибка сети");
    } finally {
      setSavingRole(null);
    }
  }

  async function handleReleaseNotifyToggle(user: User) {
    const current = user.notificationPreference?.notifyReleases ?? false;
    setTogglingRelease(user.id);
    try {
      const res = await fetch(`/api/users/${user.id}/notify-releases`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !current }),
      });
      const data = await res.json();
      if (data.success) {
        setUsers((prev) =>
          prev.map((u) =>
            u.id === user.id
              ? {
                  ...u,
                  notificationPreference: {
                    ...u.notificationPreference,
                    notifyReleases: data.data.notifyReleases,
                  },
                }
              : u
          )
        );
      } else {
        setNotice({
          title: "Настройка не сохранена",
          message: data.error?.message || "Ошибка обновления настроек",
        });
      }
    } catch {
      setNotice({ title: "Настройка не сохранена", message: "Ошибка сети" });
    } finally {
      setTogglingRelease(null);
    }
  }

  function openDeleteConfirm(user: User) {
    setDeleteError(null);
    setDeleteConfirmUser(user);
  }

  async function handleDelete(user: User) {
    setDeleting(user.id);
    setDeleteError(null);
    try {
      const res = await fetch(`/api/users/${user.id}`, { method: "DELETE" });
      const data = (await res.json()) as { success: boolean; error?: ApiErrorBody };
      if (data.success) {
        setUsers((prev) => prev.filter((u) => u.id !== user.id));
        setTotal((t) => Math.max(0, t - 1));
        setDeleteConfirmUser(null);
      } else if (data.error?.code === "USER_HAS_HISTORY") {
        // AC-A3.1: explain what blocks the delete instead of an error.
        setDeleteConfirmUser(null);
        setDeleteBlocked({
          user,
          blockers: data.error.metadata?.blockers ?? [],
          isTeamMember: data.error.metadata?.isTeamMember ?? isStaff(user.role),
        });
      } else {
        setDeleteError(data.error?.message || "Ошибка удаления");
      }
    } catch {
      setDeleteError("Ошибка сети");
    } finally {
      setDeleting(null);
    }
  }

  function handleExcluded() {
    const name = excludeTarget?.user.name || "Пользователь";
    setExcludeTarget(null);
    setBanner(`${name}: исключён из команды. Доступ закрыт, сессии завершены.`);
    void reload();
  }

  const stats = {
    superadmins: users.filter((u) => u.role === "SUPERADMIN").length,
    admins: users.filter((u) => u.role === "ADMIN").length,
    managers: users.filter((u) => u.role === "MANAGER").length,
    regular: users.filter((u) => u.role === "USER").length,
  };

  return (
    <div className="space-y-6">
      {/* Stats */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-5">
        <StatCard label="Всего" value={total} />
        <StatCard label="Суперадмины" value={stats.superadmins} color="text-red-600" />
        <StatCard label="Администраторы" value={stats.admins} color="text-rose-600" />
        <StatCard label="Менеджеры" value={stats.managers} color="text-amber-600" />
        <StatCard label="Пользователи" value={stats.regular} color="text-zinc-600" />
      </div>
      {total > PAGE_SIZE && (
        <p className="-mt-3 text-xs text-zinc-400">
          Роли посчитаны по открытой странице списка, «Всего» — по всему списку.
        </p>
      )}

      {/* Actions bar */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Поиск по имени, email, телефону..."
            className="w-full rounded-lg border border-zinc-300 bg-white px-4 py-2 pl-10 text-sm text-zinc-900 placeholder-zinc-400 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
          <svg
            className="absolute left-3 top-2.5 h-4 w-4 text-zinc-400"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
            />
          </svg>
        </div>
        <CreateUserForm
          // Новые — вверху списка: уводим на первую страницу, а не показываем
          // её строки под номером текущей.
          onUserCreated={() => (page === 0 ? void reload() : setPage(0))}
        />
      </div>

      {banner && (
        <div
          role="status"
          className="flex items-start justify-between gap-4 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800"
        >
          <span>{banner}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-green-700 hover:text-green-900"
            aria-label="Скрыть"
          >
            ✕
          </button>
        </div>
      )}

      {loadError && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{loadError}</span>{" "}
          <button type="button" onClick={() => void reload()} className="underline">Повторить</button>
        </div>
      )}

      {/* Users table */}
      <div className="rounded-xl border border-zinc-200 bg-white shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-zinc-100">
          <h2 className="font-semibold text-zinc-900">
            Список пользователей
            {search && (
              <span className="ml-2 text-sm font-normal text-zinc-400">
                найдено: {total}
              </span>
            )}
          </h2>
        </div>
        <div className="overflow-x-auto">
          {loading ? (
            <div className="px-6 py-8 text-center text-sm text-zinc-400">Загрузка...</div>
          ) : users.length === 0 ? (
            <div className="px-6 py-8 text-center text-sm text-zinc-400">
              {search ? "Ничего не найдено" : "Нет пользователей"}
            </div>
          ) : (
            <table className="admin-responsive-table w-full text-sm">
              <thead>
                <tr className="border-b border-zinc-100 bg-zinc-50 text-left text-zinc-500">
                  <th className="px-6 py-3 font-medium">Пользователь</th>
                  <th className="px-6 py-3 font-medium">Контакты</th>
                  <th className="px-6 py-3 font-medium">Вход через</th>
                  <th className="px-6 py-3 font-medium">Роль</th>
                  <th className="px-6 py-3 font-medium">Регистрация</th>
                  <th className="px-6 py-3 font-medium text-right">Действия</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-50">
                {users.map((user) => (
                  <tr key={user.id} className="hover:bg-zinc-50/50 transition-colors">
                    {/* User info */}
                    <td data-label="Пользователь" className="px-6 py-3">
                      <div className="flex items-center gap-3">
                        {user.image ? (
                          <Image
                            src={user.image}
                            alt=""
                            width={32}
                            height={32}
                            className="h-8 w-8 rounded-full object-cover"
                            unoptimized
                          />
                        ) : (
                          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-zinc-200 text-xs font-medium text-zinc-600">
                            {(user.name || "?")[0].toUpperCase()}
                          </div>
                        )}
                        <Link href={`/admin/users/${user.id}`} className="font-medium text-blue-700 hover:underline">
                          {user.name || "Без имени"}
                        </Link>
                      </div>
                    </td>

                    {/* Contacts */}
                    <td data-label="Контакты" className="px-6 py-3">
                      <div className="space-y-0.5">
                        {user.email && (
                          <div className="text-zinc-600">{user.email}</div>
                        )}
                        {user.phone && (
                          <div className="text-zinc-400 text-xs">{user.phone}</div>
                        )}
                        {!user.email && !user.phone && (
                          <span className="text-zinc-300">—</span>
                        )}
                      </div>
                    </td>

                    {/* Auth providers */}
                    <td data-label="Вход" className="px-6 py-3">
                      <AuthProviderBadges providers={user.authProviders} />
                    </td>

                    {/* Role */}
                    <td data-label="Роль" className="px-6 py-3">
                      {editingRole === user.id ? (
                        <div className="flex items-center gap-2">
                          <select
                            defaultValue={user.role}
                            disabled={savingRole === user.id}
                            onChange={(e) =>
                              handleRoleChange(user, e.target.value as Role)
                            }
                            className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-xs text-zinc-900 focus:border-blue-500 focus:outline-none"
                          >
                            <option value="USER">Пользователь</option>
                            <option value="MANAGER">Менеджер</option>
                            <option value="ADMIN">Администратор</option>
                            <option value="SUPERADMIN">Суперадмин</option>
                          </select>
                          <button
                            onClick={() => setEditingRole(null)}
                            className="text-xs text-zinc-400 hover:text-zinc-600"
                          >
                            ✕
                          </button>
                        </div>
                      ) : (
                        <button
                          onClick={() => setEditingRole(user.id)}
                          className="group flex items-center gap-1.5"
                          title="Нажмите для изменения роли"
                        >
                          <Badge variant={roleVariant[user.role]}>
                            {roleLabel[user.role]}
                          </Badge>
                          <svg
                            className="h-3 w-3 text-zinc-300 opacity-0 group-hover:opacity-100 transition-opacity"
                            fill="none"
                            stroke="currentColor"
                            viewBox="0 0 24 24"
                          >
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth={2}
                              d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z"
                            />
                          </svg>
                        </button>
                      )}
                    </td>

                    {/* Created at */}
                    <td data-label="Регистрация" className="px-6 py-3 text-zinc-400">
                      {formatDate(user.createdAt)}
                    </td>

                    {/* Actions */}
                    <td data-label="Действия" className="px-6 py-3 text-right">
                      <div className="flex items-center justify-end gap-2">
                        {(user.role === "SUPERADMIN" || user.role === "ADMIN" || user.role === "MANAGER") && (
                          <ReleaseNotifyToggle
                            enabled={user.notificationPreference?.notifyReleases ?? false}
                            loading={togglingRelease === user.id}
                            hasTelegram={!!user.telegramId}
                            onClick={() => handleReleaseNotifyToggle(user)}
                          />
                        )}
                        {user.email && (
                          <button
                            onClick={() => setResetPasswordUser(user)}
                            className="rounded-lg border border-orange-200 px-3 py-1.5 text-xs font-medium text-orange-700 hover:bg-orange-50 transition-colors"
                            title="Сбросить пароль"
                          >
                            Пароль
                          </button>
                        )}
                        <button
                          onClick={() => setPermissionsUser(user)}
                          className="rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 transition-colors"
                          title="Управление правами доступа"
                        >
                          Права
                        </button>
                        {isStaff(user.role) && (
                          <button
                            onClick={() => setExcludeTarget({ user, via: "exclude" })}
                            className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 transition-colors"
                            title="Снять роль, права и рабочие уведомления; аккаунт останется клиентом"
                          >
                            Исключить из команды
                          </button>
                        )}
                        <Button
                          variant="danger"
                          size="sm"
                          disabled={deleting === user.id}
                          onClick={() => openDeleteConfirm(user)}
                        >
                          {deleting === user.id ? "..." : "Удалить"}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Pagination */}
      {total > PAGE_SIZE && (
        <div className="flex items-center justify-between px-2">
          <p className="text-sm text-zinc-500">
            Показано {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} из {total}
          </p>
          <div className="flex gap-2">
            <button
              onClick={() => setPage(page - 1)}
              disabled={page === 0}
              className="rounded-lg border border-zinc-300 px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 transition-colors"
            >
              Назад
            </button>
            <button
              onClick={() => setPage(page + 1)}
              disabled={(page + 1) * PAGE_SIZE >= total}
              className="rounded-lg border border-zinc-300 px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 transition-colors"
            >
              Далее
            </button>
          </div>
        </div>
      )}

      {/* Permissions Modal */}
      {permissionsUser && (
        <PermissionsModal
          userId={permissionsUser.id}
          userName={permissionsUser.name}
          userRole={permissionsUser.role}
          onClose={() => setPermissionsUser(null)}
          onSaved={() => void reload()}
        />
      )}

      {/* Exclude from the team (US-A1 / US-A2) */}
      {excludeTarget && (
        <ExcludeDialog
          userId={excludeTarget.user.id}
          userName={excludeTarget.user.name}
          submitVia={excludeTarget.via}
          onClose={() => setExcludeTarget(null)}
          onExcluded={handleExcluded}
        />
      )}

      {/* Delete confirmation (replaces window.confirm) */}
      {deleteConfirmUser && (
        <ConfirmDialog
          title="Удалить пользователя?"
          message={
            <p>
              {deleteConfirmUser.name || "Без имени"} будет удалён без возможности
              восстановления. Аккаунты с историей не удаляются — тогда мы покажем, что мешает.
            </p>
          }
          confirmLabel="Удалить"
          busy={deleting === deleteConfirmUser.id}
          error={deleteError}
          onConfirm={() => handleDelete(deleteConfirmUser)}
          onClose={() => setDeleteConfirmUser(null)}
        />
      )}

      {/* Delete blocked by history (US-A3) */}
      {deleteBlocked && (
        <DeleteBlockedDialog
          userName={deleteBlocked.user.name}
          blockers={deleteBlocked.blockers}
          isTeamMember={deleteBlocked.isTeamMember}
          onClose={() => setDeleteBlocked(null)}
          onExclude={() => {
            const user = deleteBlocked.user;
            setDeleteBlocked(null);
            setExcludeTarget({ user, via: "exclude" });
          }}
        />
      )}

      {/* Seeded superadmin demotion needs an explicit confirmation (AC-A1.7) */}
      {seededRoleChange && (
        <ConfirmDialog
          title="Изменить роль?"
          message={<p>{seededRoleChange.message}</p>}
          confirmLabel="Всё равно изменить роль"
          busy={savingRole === seededRoleChange.user.id}
          error={seededRoleError}
          onConfirm={confirmSeededRoleChange}
          onClose={() => setSeededRoleChange(null)}
        />
      )}

      {notice && (
        <MessageDialog
          title={notice.title}
          message={notice.message}
          onClose={() => setNotice(null)}
        />
      )}

      {/* Reset Password Modal */}
      {resetPasswordUser && (
        <ResetPasswordModal
          userId={resetPasswordUser.id}
          userName={resetPasswordUser.name}
          userEmail={resetPasswordUser.email}
          onClose={() => setResetPasswordUser(null)}
        />
      )}
    </div>
  );
}

export function ResetPasswordModal({
  userId,
  userName,
  userEmail,
  onClose,
}: {
  userId: string;
  userName: string | null;
  userEmail: string | null;
  onClose: () => void;
}) {
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSaving(true);
    try {
      const res = await fetch(`/api/users/${userId}/password`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await res.json();
      if (data.success) {
        setDone(true);
      } else {
        setError(data.error?.message || "Ошибка сброса пароля");
      }
    } catch {
      setError("Ошибка сети");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-md rounded-xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-200 px-6 py-4">
          <div>
            <h2 className="text-lg font-semibold text-zinc-900">Сброс пароля</h2>
            <p className="text-sm text-zinc-500">
              {userName || "Без имени"} · {userEmail}
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-2 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-600 transition-colors"
          >
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="px-6 py-4">
          {done ? (
            <div className="rounded-lg bg-green-50 border border-green-200 p-4 text-sm text-green-700">
              Пароль успешно обновлён. Пользователь может войти с новым паролем.
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-zinc-700">Новый пароль</label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={6}
                  autoFocus
                  className="mt-1 block w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm text-zinc-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  placeholder="Минимум 6 символов"
                />
              </div>
              {error && <p className="text-sm text-red-600">{error}</p>}
              <div className="flex gap-3">
                <button
                  type="submit"
                  disabled={saving || password.length < 6}
                  className="rounded-lg bg-orange-600 px-4 py-2 text-sm font-medium text-white hover:bg-orange-700 disabled:opacity-50 transition-colors"
                >
                  {saving ? "Сохранение..." : "Установить пароль"}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="rounded-lg border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-50 transition-colors"
                >
                  Отмена
                </button>
              </div>
            </form>
          )}
        </div>
        {done && (
          <div className="flex justify-end border-t border-zinc-200 px-6 py-4">
            <button
              onClick={onClose}
              className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 transition-colors"
            >
              Закрыть
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function ReleaseNotifyToggle({
  enabled,
  loading,
  hasTelegram,
  onClick,
}: {
  enabled: boolean;
  loading: boolean;
  hasTelegram: boolean;
  onClick: () => void;
}) {
  const title = !hasTelegram
    ? "Telegram не привязан — нотификации недоступны"
    : enabled
    ? "Нотификации о релизах включены. Нажмите для отключения"
    : "Включить нотификации о релизах в Telegram";

  return (
    <button
      onClick={onClick}
      disabled={loading || !hasTelegram}
      title={title}
      className={[
        "inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors",
        loading ? "opacity-50 cursor-wait" : "",
        !hasTelegram
          ? "border-zinc-200 text-zinc-300 cursor-not-allowed"
          : enabled
          ? "border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100"
          : "border-zinc-300 text-zinc-500 hover:bg-zinc-50",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {/* Bell icon */}
      <svg
        className="h-3.5 w-3.5"
        fill={enabled && hasTelegram ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth={2}
        viewBox="0 0 24 24"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"
        />
      </svg>
      {loading ? "..." : enabled ? "Релизы" : "Релизы"}
    </button>
  );
}

function StatCard({
  label,
  value,
  color = "text-zinc-900",
}: {
  label: string;
  value: number;
  color?: string;
}) {
  return (
    <div className="min-w-0 rounded-xl border border-zinc-200 bg-white p-3 shadow-sm sm:p-4">
      <p className="break-words text-xs font-medium text-zinc-500">{label}</p>
      <p className={`mt-1 text-2xl font-bold ${color}`}>{value}</p>
    </div>
  );
}
