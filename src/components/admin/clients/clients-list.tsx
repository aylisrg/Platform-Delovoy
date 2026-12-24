"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ClientForm } from "./client-form";
import { formatDate } from "@/lib/format";

// F4 ADR — admin guests directory. Search + pagination + inline create form
// (по образцу suppliers-list.tsx).

type ClientRow = {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  bookingCount: number;
  totalSpent: number;
  lastActivityAt: string | null;
  createdAt: string;
};

type Props = {
  initialClients: ClientRow[];
  initialTotal: number;
  pageSize?: number;
  // F8: when set, the list is scoped to a single module (ps-park / gazebos).
  // The "+ Add guest" inline form is hidden — guests are created from the
  // global /admin/clients (or auto-upserted via createAdminBooking).
  moduleSlug?: string;
  /** Порядок первой страницы с сервера; листание и поиск идут в нём же. */
  sortBy?: "lastActivity" | "createdAt";
};

const PAGE_SIZE = 50;

export function ClientsList({
  initialClients,
  initialTotal,
  pageSize = PAGE_SIZE,
  moduleSlug,
  sortBy = "lastActivity",
}: Props) {
  const router = useRouter();
  const [clients, setClients] = useState<ClientRow[]>(initialClients);
  const [total, setTotal] = useState(initialTotal);
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [showForm, setShowForm] = useState(false);
  // Первая страница уже пришла с сервера — второй раз её не запрашиваем.
  const loadedQuery = useRef("|1");

  // Debounce search input
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  // Refetch on search/page change
  useEffect(() => {
    const query = `${debounced}|${page}`;
    if (loadedQuery.current === query) return;
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError("");
      const params = new URLSearchParams();
      if (debounced) params.set("search", debounced);
      if (moduleSlug) params.set("moduleSlug", moduleSlug);
      params.set("sortBy", sortBy);
      params.set("sortOrder", "desc");
      params.set("limit", String(pageSize));
      params.set("offset", String((page - 1) * pageSize));
      try {
        const res = await fetch(`/api/clients?${params.toString()}`);
        const json = await res.json();
        if (!json.success) throw new Error(json.error?.message ?? "Не удалось загрузить гостей");
        if (!cancelled) {
          setClients(json.data.clients);
          setTotal(json.data.total);
          loadedQuery.current = query;
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Не удалось загрузить гостей");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
      setLoading(false);
    };
  }, [debounced, page, pageSize, moduleSlug, sortBy]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  function fmtMoney(n: number) {
    return n > 0 ? `${n.toLocaleString("ru-RU")} ₽` : "—";
  }

  function fmtDate(iso: string | null) {
    if (!iso) return "—";
    return formatDate(iso);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label="Поиск гостей"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          placeholder="Поиск: имя, телефон, e-mail"
          className="min-w-0 flex-1 rounded-lg border border-zinc-300 px-3 py-2 text-sm focus:border-zinc-500 focus:outline-none"
        />
        {!moduleSlug && (
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-700"
          >
            {showForm ? "Закрыть" : "+ Создать гостя"}
          </button>
        )}
      </div>

      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {showForm && !moduleSlug && (
        <ClientForm
          mode="create"
          onCancel={() => setShowForm(false)}
          onSuccess={(id) => {
            setShowForm(false);
            router.push(`/admin/clients/${id}`);
          }}
        />
      )}

      <div className="rounded-xl border border-zinc-200 overflow-hidden bg-white">
        <table className="admin-responsive-table w-full text-sm">
          <thead className="bg-zinc-50 text-xs text-zinc-500 uppercase">
            <tr>
              <th className="text-left px-4 py-2.5">Имя</th>
              <th className="text-left px-4 py-2.5">Телефон</th>
              <th className="text-left px-4 py-2.5">E-mail</th>
              <th className="text-right px-4 py-2.5">Брони</th>
              <th className="text-right px-4 py-2.5">Потрачено</th>
              <th className="text-left px-4 py-2.5">Последняя активность</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {clients.length === 0 && !loading && (
              <tr>
                <td
                  colSpan={6}
                  className="text-center py-8 text-sm text-zinc-500"
                >
                  Гостей не найдено
                </td>
              </tr>
            )}
            {clients.map((c) => (
              <tr
                key={c.id}
                onClick={() => router.push(`/admin/clients/${c.id}`)}
                className="hover:bg-zinc-50 cursor-pointer"
              >
                <td data-label="Клиент" className="px-4 py-2.5 text-zinc-900">
                  <Link href={`/admin/clients/${c.id}`} className="font-medium text-blue-700 hover:underline">{c.name ?? "Без имени"}</Link>
                </td>
                <td data-label="Телефон" className="px-4 py-2.5 text-zinc-700 tabular-nums">
                  {c.phone ?? "—"}
                </td>
                <td data-label="Email" className="px-4 py-2.5 text-zinc-700">{c.email ?? "—"}</td>
                <td data-label="Брони" className="px-4 py-2.5 text-right tabular-nums text-zinc-700">
                  {c.bookingCount}
                </td>
                <td data-label="Потрачено" className="px-4 py-2.5 text-right tabular-nums font-medium text-zinc-900">
                  {fmtMoney(c.totalSpent)}
                </td>
                <td data-label="Последняя активность" className="px-4 py-2.5 text-zinc-500 text-xs">
                  {fmtDate(c.lastActivityAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap gap-3 items-center justify-between text-xs text-zinc-500">
        <span>
          Всего гостей: <span className="font-semibold text-zinc-700">{total}</span>
          {loading && <span className="ml-3">Загрузка...</span>}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={page === 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="rounded-md border border-zinc-300 px-2 py-1 disabled:opacity-30"
          >
            ← Пред
          </button>
          <span className="tabular-nums">
            {page} / {totalPages}
          </span>
          <button
            type="button"
            disabled={page >= totalPages || loading}
            onClick={() => setPage((p) => p + 1)}
            className="rounded-md border border-zinc-300 px-2 py-1 disabled:opacity-30"
          >
            След →
          </button>
        </div>
      </div>
    </div>
  );
}
