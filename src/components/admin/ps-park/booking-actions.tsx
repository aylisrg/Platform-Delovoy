"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { BookingStatus } from "@prisma/client";
import { ConfirmDialog } from "@/components/admin/shared/confirm-dialog";
import { RescheduleBookingButton } from "./reschedule-booking-button";

type Props = {
  bookingId: string;
  currentStatus: BookingStatus;
  /** Факты для диалога подтверждения — чтобы менеджер видел, ту ли бронь закрывает. */
  clientName?: string;
  resourceName?: string;
  /** Готовая строка вида «28.08.2026, 13:00–17:00». */
  timeLabel?: string;
  canReschedule?: boolean;
};

type ApiErrorBody = { success: false; error?: { code?: string; message?: string } };
type ApiOkBody = { success: true; data: unknown };

export function BookingActions({
  bookingId,
  currentStatus,
  clientName,
  resourceName,
  timeLabel,
  canReschedule = false,
}: Props) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [refreshing, startTransition] = useTransition();
  // Запрос ещё в пути: transition начинается только после ответа, и без этого
  // флага второй клик успевал отправить то же действие повторно.
  const [busy, setBusy] = useState(false);
  const pending = busy || refreshing;
  const [dialog, setDialog] = useState<"cancel" | "complete" | null>(null);

  /** Возвращает текст ошибки или null при успехе. */
  async function updateStatus(
    status: BookingStatus,
    opts?: { reason?: string }
  ): Promise<string | null> {
    setError(null);
    try {
      const res = await fetch(`/api/ps-park/bookings/${bookingId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, ...(opts?.reason && { reason: opts.reason }) }),
      });
      const body = (await res.json().catch(() => null)) as ApiOkBody | ApiErrorBody | null;
      if (!res.ok || !body || body.success === false) {
        return (
          (body && "error" in body && body.error?.message) ||
          `Не удалось обновить статус (HTTP ${res.status})`
        );
      }
      startTransition(() => router.refresh());
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : "Сетевая ошибка";
    }
  }

  async function runInline(action: () => Promise<string | null>) {
    setBusy(true);
    try {
      const message = await action();
      if (message) setError(message);
    } finally {
      setBusy(false);
    }
  }

  const handleInlineStatus = (status: BookingStatus) => runInline(() => updateStatus(status));

  /**
   * Заезд/неявка идут через выделенные роуты (`/checkin`, `/no-show`), а не
   * общий PATCH { status } — в них живёт конфликт-чек под блокировкой слота
   * для позднего заезда NO_SHOW → CHECKED_IN (#478); общий PATCH его не
   * повторяет (#436). NO_SHOW сюда попадает только через историю броней —
   * такая бронь не входит в ACTIVE_BOOKING_STATUSES и не видна в расписании.
   */
  async function updateStatusVia(endpoint: "checkin" | "no-show"): Promise<string | null> {
    setError(null);
    try {
      const res = await fetch(`/api/ps-park/bookings/${bookingId}/${endpoint}`, {
        method: "POST",
      });
      const body = (await res.json().catch(() => null)) as ApiOkBody | ApiErrorBody | null;
      if (!res.ok || !body || body.success === false) {
        return (
          (body && "error" in body && body.error?.message) ||
          `Не удалось выполнить действие (HTTP ${res.status})`
        );
      }
      startTransition(() => router.refresh());
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : "Сетевая ошибка";
    }
  }

  const handleCheckIn = () => runInline(() => updateStatusVia("checkin"));
  const handleMarkNoShow = () => runInline(() => updateStatusVia("no-show"));

  async function handleDialogConfirm(status: BookingStatus, reason: string | null) {
    const message = await updateStatus(status, reason ? { reason } : undefined);
    if (message) return message;
    setDialog(null);
    return null;
  }

  if (currentStatus === "CANCELLED" || currentStatus === "COMPLETED") {
    if (currentStatus === "CANCELLED" && canReschedule) return <RescheduleBookingButton bookingId={bookingId} />;
    return null;
  }

  const canComplete = currentStatus === "CONFIRMED" || currentStatus === "CHECKED_IN";
  const canCheckIn = currentStatus === "CONFIRMED" || currentStatus === "NO_SHOW";
  const canMarkNoShow = currentStatus === "CONFIRMED";

  const details = [
    ...(clientName ? [{ label: "Гость", value: clientName }] : []),
    ...(resourceName ? [{ label: "Стол", value: resourceName }] : []),
    ...(timeLabel ? [{ label: "Время", value: timeLabel }] : []),
  ];

  return (
    <div className="flex flex-col gap-1">
      {canReschedule && ["CONFIRMED", "NO_SHOW"].includes(currentStatus) && <RescheduleBookingButton bookingId={bookingId} />}
      <div className="flex gap-2">
        {currentStatus === "PENDING" && (
          <Button size="sm" disabled={pending} onClick={() => handleInlineStatus("CONFIRMED")}>
            Подтвердить
          </Button>
        )}
        {canCheckIn && (
          <Button size="sm" disabled={pending} onClick={handleCheckIn}>
            Заехал
          </Button>
        )}
        {canMarkNoShow && (
          <Button size="sm" variant="secondary" disabled={pending} onClick={handleMarkNoShow}>
            Не пришёл
          </Button>
        )}
        {canComplete && (
          <Button
            size="sm"
            variant="secondary"
            disabled={pending}
            onClick={() => { setError(null); setDialog("complete"); }}
          >
            Завершить
          </Button>
        )}
        <Button
          size="sm"
          variant="danger"
          disabled={pending}
          onClick={() => { setError(null); setDialog("cancel"); }}
        >
          Отменить
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-red-600">
          {error}
        </p>
      )}

      <ConfirmDialog
        open={dialog === "complete"}
        title="Завершить бронь?"
        description="Бронь уйдёт из расписания и слот освободится."
        details={details}
        warning="Переоткрыть бронь сможет только суперадмин и только в течение 24 часов — через «Историю брони»."
        confirmLabel="Да, завершить"
        variant="neutral"
        onCancel={() => setDialog(null)}
        onConfirm={(reason) => handleDialogConfirm("COMPLETED", reason)}
      />

      <ConfirmDialog
        open={dialog === "cancel"}
        title="Отменить бронь?"
        description="Бронь исчезнет из расписания, слот освободится и его сможет занять другой гость."
        details={details}
        warning="Вернуть бронь сможет только суперадмин и только в течение 24 часов — через «Историю брони», если слот к тому моменту свободен."
        confirmLabel="Да, отменить бронь"
        variant="danger"
        reason={{
          label: "Причина отмены",
          placeholder: "Гость отказался, дубль, техническая накладка…",
        }}
        onCancel={() => setDialog(null)}
        onConfirm={(reason) => handleDialogConfirm("CANCELLED", reason)}
      />
    </div>
  );
}
