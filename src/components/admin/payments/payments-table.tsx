"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { formatDateTime } from "@/lib/format";
import { Dialog } from "@/components/ui/dialog";
import { useUrlState, updateUrlState } from "@/hooks/use-url-state";
import { AdminHeader } from "@/components/admin/header";

type PaymentRefundRow = {
  id: string;
  amount: string;
  status: string;
  reason: string;
  createdAt: string;
};

type PaymentRow = {
  id: string;
  provider: string;
  providerPaymentId: string | null;
  status: string;
  amount: string;
  refundedAmount: string;
  moduleSlug: string;
  subjectType: string;
  subjectId: string;
  description: string;
  paymentMethodType: string | null;
  cancellationReason: string | null;
  confirmationUrl: string | null;
  isTest: boolean;
  paidAt: string | null;
  createdAt: string;
  refunds: PaymentRefundRow[];
};

const STATUS_LABELS: Record<string, string> = {
  PENDING: "Ожидает оплаты",
  WAITING_FOR_CAPTURE: "Холд",
  SUCCEEDED: "Оплачен",
  CANCELED: "Отменён",
  REFUNDED: "Возвращён",
  PARTIALLY_REFUNDED: "Частичный возврат",
};

const STATUS_COLORS: Record<string, string> = {
  PENDING: "bg-amber-100 text-amber-700",
  WAITING_FOR_CAPTURE: "bg-blue-100 text-blue-700",
  SUCCEEDED: "bg-green-100 text-green-700",
  CANCELED: "bg-gray-100 text-gray-600",
  REFUNDED: "bg-purple-100 text-purple-700",
  PARTIALLY_REFUNDED: "bg-purple-100 text-purple-700",
};

const MODULE_LABELS: Record<string, string> = {
  gazebos: "Барбекю Парк",
  "ps-park": "Плей Парк",
  cafe: "Кафе",
};

const PER_PAGE = 25;

export function RefundDialog({
  payment,
  onClose,
  onSuccess,
}: {
  payment: PaymentRow;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const amount = (
    Number(payment.amount) - Number(payment.refundedAmount)
  ).toFixed(2);
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    if (reason.trim().length < 3 || reason.trim().length > 300) {
      setError("Укажите причину: от 3 до 300 символов.");
      return;
    }
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/payments/${payment.id}/refund`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: reason.trim() }),
      });
      const json = await response.json();
      if (!response.ok || !json.success) {
        setError(
          json.error?.message ??
            "Не удалось оформить возврат. Попробуйте ещё раз.",
        );
        return;
      }
      onSuccess();
    } catch {
      setError("Нет связи с сервером. Причина сохранена — попробуйте ещё раз.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog title="Возврат платежа" onClose={onClose} busy={busy}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-gray-600">
          {MODULE_LABELS[payment.moduleSlug] ?? payment.moduleSlug} ·{" "}
          {payment.description}
        </p>
        <p className="text-2xl font-semibold">{formatMoney(amount)}</p>
        <p className="text-sm">
          Будет возвращена вся оставшаяся сумма на исходный способ оплаты. После
          отправки отменить возврат нельзя.
        </p>
        <label className="grid gap-2 font-medium" htmlFor="refund-reason">
          Причина возврата
        </label>
        <textarea
          id="refund-reason"
          data-autofocus
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          disabled={busy}
          maxLength={300}
          rows={3}
          aria-invalid={Boolean(error)}
          aria-describedby="refund-help refund-error"
          className="w-full rounded-lg border border-gray-300 p-3 text-base"
        />
        <p id="refund-help" className="text-sm text-gray-600">
          От 3 до 300 символов. Причина сохранится в истории платежа.
        </p>
        <p id="refund-error" role="alert" className="text-sm text-red-700">
          {error}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="min-h-11 rounded-lg border px-4"
          >
            Отмена
          </button>
          <button
            type="submit"
            disabled={busy}
            className="min-h-11 rounded-lg bg-red-700 px-4 text-white disabled:opacity-50"
          >
            {busy ? "Отправляем…" : `Вернуть ${formatMoney(amount)}`}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function formatMoney(value: string): string {
  return `${Number(value).toLocaleString("ru-RU", { minimumFractionDigits: 2 })} ₽`;
}

export type PaymentsTableProps = {
  /** Полный URL вебхука для ЛК ЮKassa — только для SUPERADMIN, иначе null. */
  webhookUrl: string | null;
  /** Заданы ли YOOKASSA_SHOP_ID/SECRET_KEY в окружении сервера. */
  configured: boolean;
};

export function PaymentsTable({ webhookUrl, configured }: PaymentsTableProps) {
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [total, setTotal] = useState(0);
  const query = useUrlState();
  const requestedPage = Number(query.get("page"));
  const page =
    Number.isSafeInteger(requestedPage) && requestedPage > 0
      ? requestedPage
      : 1;
  const statusFilter = Object.hasOwn(STATUS_LABELS, query.get("status") ?? "")
    ? query.get("status")!
    : "";
  const moduleFilter = Object.hasOwn(MODULE_LABELS, query.get("module") ?? "")
    ? query.get("module")!
    : "";
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refundPayment, setRefundPayment] = useState<PaymentRow | null>(null);
  const [notice, setNotice] = useState("");
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const current = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        perPage: String(PER_PAGE),
      });
      if (statusFilter) params.set("status", statusFilter);
      if (moduleFilter) params.set("moduleSlug", moduleFilter);
      const res = await fetch(`/api/payments?${params}`);
      const json = await res.json();
      if (current !== requestId.current) return;
      if (!json.success) {
        setError(json.error?.message ?? "Не удалось загрузить платежи");
        return;
      }
      setPayments(json.data);
      setTotal(json.meta?.total ?? 0);
    } catch {
      if (current === requestId.current)
        setError("Не удалось загрузить платежи");
    } finally {
      if (current === requestId.current) setLoading(false);
    }
  }, [page, statusFilter, moduleFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const totalPages = Math.max(1, Math.ceil(total / PER_PAGE));

  return (
    <div className="min-h-screen bg-gray-50">
      <AdminHeader title="Платежи" />
      <p className="mx-auto max-w-7xl px-4 pt-4 text-sm text-gray-600">
        Деловой Парк · Оплаты бронирований и заказов кафе
      </p>

      {refundPayment && (
        <RefundDialog
          payment={refundPayment}
          onClose={() => setRefundPayment(null)}
          onSuccess={() => {
            setRefundPayment(null);
            setNotice(
              "Запрос на возврат принят. Статус обновится после подтверждения платёжной системой.",
            );
            void load();
          }}
        />
      )}
      <main className="mx-auto max-w-7xl px-4 py-6">
        {!configured && (
          <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            Онлайн-оплата не настроена: на сервере не заданы ключи ЮKassa
            (YOOKASSA_SHOP_ID / YOOKASSA_SECRET_KEY). POS-приём работает как
            обычно.
          </div>
        )}

        {webhookUrl && (
          <details className="mb-4 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
            <summary className="cursor-pointer font-medium">
              Настройка вебхука ЮKassa (для суперадмина)
            </summary>
            <p className="mt-2">
              Вставьте этот URL в ЛК ЮKassa → Интеграция → HTTP-уведомления и
              отметьте события: payment.succeeded, payment.waiting_for_capture,
              payment.canceled, refund.succeeded.
            </p>
            <p className="mt-2 break-all rounded bg-white px-2 py-1 font-mono text-xs">
              {webhookUrl}
            </p>
            <button
              type="button"
              onClick={() => navigator.clipboard.writeText(webhookUrl)}
              className="mt-2 rounded-lg border border-blue-300 px-3 py-1 text-xs hover:bg-blue-100"
            >
              Скопировать URL
            </button>
          </details>
        )}

        <div className="mb-4 flex flex-wrap items-center gap-3">
          <label className="grid gap-1 text-sm">
            Статус платежа
            <select
              value={statusFilter}
              onChange={(e) => {
                updateUrlState({ page: null, status: e.target.value });
              }}
              className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">Все статусы</option>
              {Object.entries(STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>

          <label className="grid gap-1 text-sm">
            Модуль
            <select
              value={moduleFilter}
              onChange={(e) => {
                updateUrlState({ page: null, module: e.target.value });
              }}
              className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">Все модули</option>
              {Object.entries(MODULE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>

          <span className="ml-auto text-sm text-gray-500">Всего: {total}</span>
        </div>

        {notice && (
          <p
            role="status"
            className="mb-4 rounded-lg bg-green-50 p-3 text-sm text-green-800"
          >
            {notice}
          </p>
        )}
        {error && (
          <div className="mb-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
          <table className="admin-responsive-table w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-left text-xs uppercase text-gray-500">
                <th className="px-4 py-3">Создан</th>
                <th className="px-4 py-3">Модуль</th>
                <th className="px-4 py-3">Описание</th>
                <th className="px-4 py-3">Сумма</th>
                <th className="px-4 py-3">Статус</th>
                <th className="px-4 py-3">Способ</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-8 text-center text-gray-400"
                  >
                    Загрузка…
                  </td>
                </tr>
              ) : payments.length === 0 ? (
                <tr>
                  <td
                    colSpan={7}
                    className="px-4 py-8 text-center text-gray-400"
                  >
                    Платежей пока нет
                  </td>
                </tr>
              ) : (
                payments.map((p) => {
                  const refundable =
                    p.status === "SUCCEEDED" ||
                    p.status === "PARTIALLY_REFUNDED";
                  return (
                    <tr
                      key={p.id}
                      className="border-b border-gray-100 last:border-0"
                    >
                      <td
                        data-label="Создан"
                        className="whitespace-nowrap px-4 py-3 text-gray-600"
                      >
                        {formatDateTime(p.createdAt)}
                        {p.isTest && (
                          <span className="ml-1 rounded bg-yellow-100 px-1 text-[10px] text-yellow-700">
                            TEST
                          </span>
                        )}
                      </td>
                      <td
                        data-label="Модуль"
                        className="whitespace-nowrap px-4 py-3"
                      >
                        {MODULE_LABELS[p.moduleSlug] ?? p.moduleSlug}
                      </td>
                      <td
                        data-label="Описание"
                        className="max-w-xs truncate px-4 py-3"
                        title={p.description}
                      >
                        {p.description}
                        {p.cancellationReason && (
                          <div className="text-xs text-gray-400">
                            {p.cancellationReason}
                          </div>
                        )}
                      </td>
                      <td
                        data-label="Сумма"
                        className="whitespace-nowrap px-4 py-3 font-medium"
                      >
                        {formatMoney(p.amount)}
                        {Number(p.refundedAmount) > 0 && (
                          <div className="text-xs text-purple-600">
                            возврат {formatMoney(p.refundedAmount)}
                          </div>
                        )}
                      </td>
                      <td
                        data-label="Статус"
                        className="whitespace-nowrap px-4 py-3"
                      >
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs ${STATUS_COLORS[p.status] ?? "bg-gray-100 text-gray-600"}`}
                        >
                          {STATUS_LABELS[p.status] ?? p.status}
                        </span>
                      </td>
                      <td
                        data-label="Способ"
                        className="whitespace-nowrap px-4 py-3 text-gray-500"
                      >
                        {p.paymentMethodType ?? "—"}
                      </td>
                      <td
                        data-label="Действия"
                        className="whitespace-nowrap px-4 py-3 text-right"
                      >
                        {refundable && (
                          <button
                            onClick={() => setRefundPayment(p)}
                            disabled={p.refunds.some(
                              (refund) => refund.status === "PENDING",
                            )}
                            className="rounded-lg border border-red-200 px-3 py-1 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50"
                          >
                            {p.refunds.some(
                              (refund) => refund.status === "PENDING",
                            )
                              ? "Возврат обрабатывается"
                              : "Вернуть"}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {totalPages > 1 && (
          <div className="mt-4 flex items-center justify-center gap-2 text-sm">
            <button
              aria-label="Предыдущая страница"
              onClick={() =>
                updateUrlState({ page: String(Math.max(1, page - 1)) })
              }
              disabled={page <= 1}
              className="rounded-lg border border-gray-300 px-3 py-1 disabled:opacity-40"
            >
              ←
            </button>
            <span className="text-gray-500">
              {page} / {totalPages}
            </span>
            <button
              aria-label="Следующая страница"
              onClick={() =>
                updateUrlState({ page: String(Math.min(totalPages, page + 1)) })
              }
              disabled={page >= totalPages}
              className="rounded-lg border border-gray-300 px-3 py-1 disabled:opacity-40"
            >
              →
            </button>
          </div>
        )}

        <p className="mt-4 text-xs text-gray-400">
          Возвраты всегда полные. Автовозвраты по политике отмены (более 24
          часов до начала) система выполняет сама; кнопка «Вернуть» — ручное
          исключение, доступна только суперадмину.
        </p>
      </main>
    </div>
  );
}
