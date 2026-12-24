"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { TimelineBooking, BookingBill } from "@/modules/ps-park/types";
import { formatDate as formatDateUnified, formatTime as formatTimeUnified } from "@/lib/format";
import { SessionBillModal, type PaymentSplit } from "./session-bill-modal";
import { ConfirmDialog } from "@/components/admin/shared/confirm-dialog";
import { BookingHistory } from "@/components/admin/shared/booking-history";
import { PaymentBadge } from "@/components/admin/shared/payment-badge";
import { BookingStatusSelect, PAID_OPTION, type StatusSelectValue } from "@/components/admin/shared/booking-status-select";
import { BookingPaymentModal } from "@/components/admin/shared/booking-payment-modal";
import { getBookingPaymentSummary } from "@/modules/booking/payment-status";
import { RescheduleBookingButton } from "./reschedule-booking-button";

type ApiErrorBody = { success: false; error?: { code?: string; message?: string } };
type ApiOkBody = { success: true; data: unknown };

type Props = {
  booking: TimelineBooking;
  resourceName: string;
  pricePerHour: number | null;
  isActiveNow: boolean;
  onClose: () => void;
  onStatusChanged: () => void;
};

export function BookingDetailCard({
  booking,
  resourceName,
  pricePerHour,
  isActiveNow,
  onClose,
  onStatusChanged,
}: Props) {
  const [actionLoading, setActionLoading] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [bill, setBill] = useState<BookingBill | null>(null);
  const [loadingBill, setLoadingBill] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  // Счёт заполнен, но PATCH ещё не ушёл — ждём явного «Да, завершить» (AC-1).
  const [pendingSplit, setPendingSplit] = useState<PaymentSplit | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [maxDiscount, setMaxDiscount] = useState(30);

  const meta = booking.metadata as Record<string, unknown> | null;
  const playerCount = meta?.playerCount as number | undefined;
  const comment = meta?.comment as string | undefined;
  const email = meta?.email as string | undefined;
  const items = meta?.items as Array<{ skuName: string; quantity: number; price: number }> | undefined;
  const itemsTotal = meta?.itemsTotal as number | undefined;
  const totalPrice = meta?.totalPrice as number | undefined;

  const start = new Date(booking.startTime);
  const end = new Date(booking.endTime);
  const hours = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60) * 10) / 10;

  const isPending = booking.status === "PENDING";
  const awaitsOnlinePayment = isPending && meta?.paymentPurpose === "reservation";
  const isCheckedIn = booking.status === "CHECKED_IN";
  // #436: роуты /checkin и /no-show существовали, но ни одна кнопка их не
  // вызывала — статус CHECKED_IN был недостижим вручную.
  const canCheckIn = booking.status === "CONFIRMED";
  const canMarkNoShow = booking.status === "CONFIRMED";
  const payment = getBookingPaymentSummary(booking);

  const formatTime = (d: Date) => formatTimeUnified(d);

  const formatDate = (d: Date) => formatDateUnified(d);

  /**
   * Возвращает текст ошибки или null при успехе — чтобы вызов из
   * ConfirmDialog показал ошибку внутри диалога, а не за его спиной.
   */
  async function updateStatus(
    status: string,
    extra?: Record<string, unknown>
  ): Promise<string | null> {
    setActionLoading(true);
    try {
      const res = await fetch(`/api/ps-park/bookings/${booking.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, ...extra }),
      });
      const body = (await res.json().catch(() => null)) as ApiOkBody | ApiErrorBody | null;
      if (!res.ok || !body || body.success === false) {
        return (
          (body && "error" in body && body.error?.message) ||
          `Не удалось обновить статус (HTTP ${res.status})`
        );
      }
      onStatusChanged();
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : "Сетевая ошибка";
    } finally {
      setActionLoading(false);
    }
  }

  async function handleInlineStatus(status: string) {
    setApiError(null);
    const message = await updateStatus(status);
    if (message) setApiError(message);
  }

  /**
   * Заезд/неявка идут через выделенные роуты (`/checkin`, `/no-show`), а не
   * общий PATCH { status } — в них живёт конфликт-чек под блокировкой слота
   * для позднего заезда NO_SHOW → CHECKED_IN (#478); общий PATCH его не
   * повторяет (#436).
   */
  async function updateStatusVia(endpoint: "checkin" | "no-show"): Promise<string | null> {
    setActionLoading(true);
    try {
      const res = await fetch(`/api/ps-park/bookings/${booking.id}/${endpoint}`, {
        method: "POST",
      });
      const body = (await res.json().catch(() => null)) as ApiOkBody | ApiErrorBody | null;
      if (!res.ok || !body || body.success === false) {
        return (
          (body && "error" in body && body.error?.message) ||
          `Не удалось выполнить действие (HTTP ${res.status})`
        );
      }
      onStatusChanged();
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : "Сетевая ошибка";
    } finally {
      setActionLoading(false);
    }
  }

  async function handleCheckIn() {
    setApiError(null);
    const message = await updateStatusVia("checkin");
    if (message) setApiError(message);
  }

  async function handleMarkNoShow() {
    setApiError(null);
    const message = await updateStatusVia("no-show");
    if (message) setApiError(message);
  }

  async function handleConfirmCancel(reason: string | null) {
    const message = await updateStatus("CANCELLED", reason ? { reason } : undefined);
    if (message) return message;
    setCancelOpen(false);
    return null;
  }

  // «Завершить» — тот же паттерн, что уже работает в CompleteSessionButton
  // (таблица активных сессий): счёт с товарами/скидкой требует сначала
  // подтянуть /bill и /settings, а не слать пустой PATCH { status: "COMPLETED" }.
  async function handleCompleteClick() {
    setLoadingBill(true);
    setApiError(null);
    try {
      const [billRes, settingsRes] = await Promise.all([
        fetch(`/api/ps-park/bookings/${booking.id}/bill`),
        fetch("/api/ps-park/settings"),
      ]);
      const billData = await billRes.json();
      if (billData.success) {
        setBill(billData.data);
      } else {
        setApiError(billData.error?.message ?? "Не удалось загрузить счёт");
      }
      const settingsData = await settingsRes.json();
      if (settingsData.success && typeof settingsData.data?.maxDiscountPercent === "number") {
        setMaxDiscount(settingsData.data.maxDiscountPercent);
      }
    } catch {
      setApiError("Ошибка при загрузке счёта");
    } finally {
      setLoadingBill(false);
    }
  }

  /** Единая точка входа из выпадающего списка статусов. */
  function handleStatusSelect(value: StatusSelectValue) {
    setApiError(null);
    if (value === PAID_OPTION) return setPayOpen(true);
    if (value === "COMPLETED") return void handleCompleteClick();
    if (value === "CANCELLED") return setCancelOpen(true);
    void handleInlineStatus(value);
  }

  async function handleRecordPayment(cashAmount: number, cardAmount: number) {
    try {
      const res = await fetch(`/api/ps-park/bookings/${booking.id}/payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cashAmount, cardAmount }),
      });
      const body = (await res.json().catch(() => null)) as ApiOkBody | ApiErrorBody | null;
      if (!res.ok || !body || body.success === false) {
        return (
          (body && "error" in body && body.error?.message) ||
          `Не удалось записать оплату (HTTP ${res.status})`
        );
      }
      setPayOpen(false);
      onStatusChanged();
      return null;
    } catch {
      return "Сетевая ошибка";
    }
  }

  /** Счёт заполнен — показываем последний вопрос вместо немедленного PATCH. */
  function handleConfirmBill(split: PaymentSplit) {
    setApiError(null);
    setPendingSplit(split);
  }

  async function handleConfirmComplete(): Promise<string | null> {
    const split = pendingSplit;
    if (!split) return "Счёт не заполнен";
    setConfirming(true);
    try {
      const payload: Record<string, unknown> = {
        status: "COMPLETED",
        cashAmount: split.cashAmount,
        cardAmount: split.cardAmount,
      };
      if (split.discountPercent && split.discountPercent > 0 && split.discountReason) {
        payload.discountPercent = split.discountPercent;
        payload.discountReason = split.discountReason;
        if (split.discountNote) payload.discountNote = split.discountNote;
      }
      const res = await fetch(`/api/ps-park/bookings/${booking.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (!data?.success) {
        return data?.error?.message ?? "Ошибка при завершении";
      }
      setPendingSplit(null);
      setBill(null);
      onStatusChanged();
      return null;
    } catch {
      return "Не удалось завершить сессию";
    } finally {
      setConfirming(false);
    }
  }

  // Compute cost
  const hoursCost = pricePerHour ? hours * pricePerHour : null;
  const totalBill = (hoursCost ?? 0) + (itemsTotal ?? 0);

  return (
    <div className="mt-3 rounded-xl border border-zinc-200 bg-white shadow-lg overflow-hidden animate-in slide-in-from-top-2 duration-200">
      {/* Header */}
      <div className={`px-4 py-3 flex items-center justify-between ${
        isActiveNow || isCheckedIn
          ? "bg-emerald-50 border-b border-emerald-200"
          : isPending
          ? "bg-amber-50 border-b border-amber-200"
          : "bg-zinc-50 border-b border-zinc-200"
      }`}>
        <div className="flex items-center gap-2">
          {(isActiveNow || isCheckedIn) && (
            <span className="inline-block h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
          )}
          <h3 className="text-sm font-semibold text-zinc-900">
            {booking.clientName ?? "Без имени"}
          </h3>
          <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
            isActiveNow || isCheckedIn
              ? "bg-emerald-200 text-emerald-800"
              : isPending
              ? "bg-amber-200 text-amber-800"
              : "bg-emerald-100 text-emerald-700"
          }`}>
            {isActiveNow || isCheckedIn ? "Играет" : isPending ? "Ожидает" : "Подтверждена"}
          </span>
          <PaymentBadge booking={booking} />
        </div>
        <button
          onClick={onClose}
          className="text-zinc-400 hover:text-zinc-600 transition-colors p-1 -m-1"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Единый переключатель статуса — раньше «как поменять статус» было
          неочевидно: кнопки зависели от состояния, заезд и неявка вообще
          отсутствовали. */}
      <div className="px-4 py-2.5 border-b border-zinc-100 bg-white">
        <BookingStatusSelect
          currentStatus={booking.status}
          startTime={start}
          paymentState={payment.state}
          disabled={actionLoading || loadingBill}
          awaitsOnlinePayment={awaitsOnlinePayment}
          onSelect={handleStatusSelect}
        />
        {awaitsOnlinePayment && <p className="mt-1 text-xs text-zinc-600">Ожидается предоплата через ЮKassa.</p>}
      </div>

      {/* Body */}
      {meta?.paymentPurpose === "reservation" && booking.status === "CONFIRMED" && (
        <div className="px-4 py-2"><RescheduleBookingButton bookingId={booking.id} onChanged={onStatusChanged} /></div>
      )}
      <div className="px-4 py-3 grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
        {/* Resource */}
        <div>
          <div className="text-xs text-zinc-400 mb-0.5">Стол</div>
          <div className="font-medium text-zinc-900">{resourceName}</div>
        </div>

        {/* Date & Time */}
        <div>
          <div className="text-xs text-zinc-400 mb-0.5">Время</div>
          <div className="font-medium text-zinc-900">
            {formatDate(start)}, {formatTime(start)}–{formatTime(end)}
          </div>
        </div>

        {/* Duration */}
        <div>
          <div className="text-xs text-zinc-400 mb-0.5">Длительность</div>
          <div className="font-medium text-zinc-900">{hours} ч</div>
        </div>

        {/* Players */}
        <div>
          <div className="text-xs text-zinc-400 mb-0.5">Игроков</div>
          <div className="font-medium text-zinc-900">{playerCount ?? "—"}</div>
        </div>

        {/* Phone */}
        {booking.clientPhone && (
          <div>
            <div className="text-xs text-zinc-400 mb-0.5">Телефон</div>
            <a href={`tel:${booking.clientPhone}`} className="font-medium text-blue-600 hover:underline">
              {booking.clientPhone}
            </a>
          </div>
        )}

        {/* Email */}
        {email && (
          <div>
            <div className="text-xs text-zinc-400 mb-0.5">Email</div>
            <a href={`mailto:${email}`} className="font-medium text-blue-600 hover:underline">
              {email}
            </a>
          </div>
        )}

        {/* Price per hour */}
        {pricePerHour && (
          <div>
            <div className="text-xs text-zinc-400 mb-0.5">Тариф</div>
            <div className="font-medium text-zinc-900">{pricePerHour} ₽/ч</div>
          </div>
        )}

        {/* Comment */}
        {comment && (
          <div className="col-span-2 sm:col-span-4">
            <div className="text-xs text-zinc-400 mb-0.5">Комментарий</div>
            <div className="text-zinc-700">{comment}</div>
          </div>
        )}
      </div>

      {/* Items (if any) */}
      {items && items.length > 0 && (
        <div className="px-4 pb-3 border-t border-zinc-100 pt-3">
          <div className="text-xs text-zinc-400 mb-1.5">Товары</div>
          <div className="space-y-1">
            {items.map((item, i) => (
              <div key={i} className="flex justify-between text-sm">
                <span className="text-zinc-700">
                  {item.skuName} <span className="text-zinc-400">x{item.quantity}</span>
                </span>
                <span className="text-zinc-900 font-medium">{item.price * item.quantity} ₽</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Bill summary */}
      {(hoursCost !== null || (itemsTotal && itemsTotal > 0)) && (
        <div className="px-4 pb-3 border-t border-zinc-100 pt-3">
          <div className="flex justify-between text-sm">
            {hoursCost !== null && (
              <>
                <span className="text-zinc-500">Аренда ({hours} ч × {pricePerHour} ₽)</span>
                <span className="text-zinc-900">{hoursCost} ₽</span>
              </>
            )}
          </div>
          {itemsTotal && itemsTotal > 0 && (
            <div className="flex justify-between text-sm mt-1">
              <span className="text-zinc-500">Товары</span>
              <span className="text-zinc-900">{itemsTotal} ₽</span>
            </div>
          )}
          <div className="flex justify-between text-sm mt-2 pt-2 border-t border-zinc-100 font-semibold">
            <span className="text-zinc-900">Итого</span>
            <span className="text-zinc-900">{totalPrice ?? totalBill} ₽</span>
          </div>
        </div>
      )}

      {apiError && !bill && (
        <p role="alert" className="px-4 pb-2 text-xs text-red-600">
          {apiError}
        </p>
      )}

      <BookingHistory
        bookingId={booking.id}
        moduleSlug="ps-park"
        bookingLabel={`${resourceName} · ${formatDate(start)} · ${booking.clientName ?? "без имени"}`}
        onRestored={onStatusChanged}
        open={historyOpen}
      />

      {/* Actions */}
      <div className="px-4 py-3 bg-zinc-50 border-t border-zinc-200 flex items-center gap-2 flex-wrap">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => setHistoryOpen((v) => !v)}
          disabled={actionLoading}
        >
          {historyOpen ? "Скрыть историю" : "История"}
        </Button>
        {isPending && !awaitsOnlinePayment && (
          <Button
            size="sm"
            onClick={() => handleInlineStatus("CONFIRMED")}
            disabled={actionLoading}
          >
            Подтвердить
          </Button>
        )}
        {canCheckIn && (
          <Button size="sm" onClick={handleCheckIn} disabled={actionLoading}>
            Заехал
          </Button>
        )}
        {canMarkNoShow && (
          <Button size="sm" variant="secondary" onClick={handleMarkNoShow} disabled={actionLoading}>
            Не пришёл
          </Button>
        )}
        {(booking.status === "CONFIRMED" || booking.status === "CHECKED_IN") && (
          <Button
            size="sm"
            variant="secondary"
            onClick={handleCompleteClick}
            disabled={actionLoading || loadingBill}
          >
            {loadingBill ? "..." : "Завершить"}
          </Button>
        )}
        <Button
          size="sm"
          variant="danger"
          onClick={() => { setApiError(null); setCancelOpen(true); }}
          disabled={actionLoading}
        >
          Отменить
        </Button>
        <div className="flex-1" />
        <button
          onClick={onClose}
          className="text-xs text-zinc-400 hover:text-zinc-600 transition-colors"
        >
          Закрыть
        </button>
      </div>

      <ConfirmDialog
        open={cancelOpen}
        title="Отменить бронь?"
        description="Бронь исчезнет из расписания, слот освободится и его сможет занять другой гость."
        details={[
          { label: "Гость", value: booking.clientName ?? "Без имени" },
          { label: "Стол", value: resourceName },
          {
            label: "Время",
            value: `${formatDate(start)}, ${formatTime(start)}–${formatTime(end)}`,
          },
          ...(totalPrice !== undefined || totalBill > 0
            ? [{ label: "Сумма", value: `${(totalPrice ?? totalBill).toLocaleString("ru-RU")} ₽` }]
            : []),
        ]}
        warning="Вернуть бронь сможет только суперадмин и только в течение 24 часов — через «Историю брони», если слот к тому моменту свободен."
        confirmLabel="Да, отменить бронь"
        variant="danger"
        reason={{
          label: "Причина отмены",
          placeholder: "Гость отказался, дубль, техническая накладка…",
        }}
        onCancel={() => setCancelOpen(false)}
        onConfirm={handleConfirmCancel}
      />

      {bill && (
        <SessionBillModal
          bill={bill}
          isOpen={!!bill}
          onClose={() => { setBill(null); setApiError(null); }}
          onConfirm={handleConfirmBill}
          confirming={confirming}
          maxDiscountPercent={maxDiscount}
          apiError={apiError}
        />
      )}

      {/* Последний вопрос перед необратимым завершением (AC-1). Рендерится
          после модалки счёта, чтобы лечь поверх неё. */}
      <ConfirmDialog
        open={pendingSplit !== null}
        title="Завершить бронь?"
        description="Бронь пропадёт из расписания, слот станет доступен для новых броней."
        details={[
          { label: "Гость", value: booking.clientName ?? "Без имени" },
          { label: "Стол", value: resourceName },
          {
            label: "Время",
            value: `${formatDate(start)}, ${formatTime(start)}–${formatTime(end)}`,
          },
          {
            label: "Наличные",
            value: `${(pendingSplit?.cashAmount ?? 0).toLocaleString("ru-RU")} ₽`,
          },
          {
            label: "Карта",
            value: `${(pendingSplit?.cardAmount ?? 0).toLocaleString("ru-RU")} ₽`,
          },
          // AC-2: онлайн-предоплата уже проведена — не берём деньги дважды.
          ...(payment.online > 0
            ? [{
                label: "Оплачено онлайн",
                value: `${payment.online.toLocaleString("ru-RU")} ₽ (уже учтено)`,
              }]
            : []),
        ]}
        warning="Переоткрыть бронь сможет только суперадмин и только в течение 24 часов — через «Историю брони»."
        confirmLabel="Да, завершить"
        variant="neutral"
        onCancel={() => setPendingSplit(null)}
        onConfirm={handleConfirmComplete}
      />

      {/* Монтируем только на время показа: поле суммы заполняется остатком при
          открытии, а не тем, что был при первом рендере карточки. */}
      {payOpen && (
        <BookingPaymentModal
          open
          outstanding={payment.outstanding > 0 ? payment.outstanding : (totalPrice ?? totalBill)}
          bookingLabel={`${resourceName} · ${booking.clientName ?? "без имени"}`}
          onCancel={() => setPayOpen(false)}
          onConfirm={handleRecordPayment}
        />
      )}
    </div>
  );
}
