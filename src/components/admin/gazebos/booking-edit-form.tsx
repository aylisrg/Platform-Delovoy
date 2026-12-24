"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import type { GazeboResource, TimelineBooking } from "@/modules/gazebos/types";
import { formatTime, formatDate, toISODate } from "@/lib/format";

type Props = {
  booking: TimelineBooking;
  resourceName: string;
  /** Применённая ставка часа (из metadata, учитывает выходные) — для превью. */
  appliedRate: number | null;
  onClose: () => void;
  onSaved: () => void;
};

function durationHours(startHHMM: string, endHHMM: string): number {
  const [sh, sm] = startHHMM.split(":").map(Number);
  const [eh, em] = endHHMM.split(":").map(Number);
  return ((eh * 60 + em) - (sh * 60 + sm)) / 60;
}

/**
 * Редактирование существующей брони админом: дата, беседка, время, контакт
 * клиента. Отправляет PATCH /api/gazebos/bookings/:id без поля status
 * (режим правки) — сервер (rescheduleBooking) сам проверяет конфликт слота
 * под блокировкой и уведомляет о переносе (#433, #439).
 */
export function GazeboBookingEditForm({
  booking,
  resourceName,
  appliedRate,
  onClose,
  onSaved,
}: Props) {
  const router = useRouter();
  const meta = booking.metadata as Record<string, unknown> | null;

  const [dateInput, setDateInput] = useState(toISODate(booking.startTime));
  const [resourceId, setResourceId] = useState(booking.resourceId);
  const [resources, setResources] = useState<GazeboResource[]>([]);
  const [startInput, setStartInput] = useState(formatTime(booking.startTime));
  const [endInput, setEndInput] = useState(formatTime(booking.endTime));
  const [clientName, setClientName] = useState(booking.clientName ?? "");
  const [clientPhone, setClientPhone] = useState(booking.clientPhone ?? "");
  const [guestCount, setGuestCount] = useState(
    typeof meta?.guestCount === "number" ? String(meta.guestCount) : "",
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/gazebos")
      .then((res) => res.json())
      .then((data) => {
        if (data.success) setResources(data.data);
      })
      .catch(() => {
        // Список не загрузился — селект останется с текущей беседкой (fallback ниже).
      });
  }, []);

  const hours = durationHours(startInput, endInput);
  // Часы работы — в настройках модуля, их проверяет сервер. Свои «08:00–23:00»
  // не давали сохранить бронь, если беседки открываются раньше.
  const validTime = startInput !== "" && startInput < endInput;
  const estimate =
    appliedRate && hours > 0 ? Math.round(hours * appliedRate) : null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!validTime || submitting) return;
    // Стереть контакт сервер не умеет — раньше форма молча сохраняла старый.
    const cleared = [
      booking.clientName && !clientName.trim() && "имя клиента",
      booking.clientPhone && !clientPhone.trim() && "телефон",
      typeof meta?.guestCount === "number" && !guestCount && "количество гостей",
    ].filter(Boolean);
    if (cleared.length > 0) {
      setError(`Нельзя оставить пустым: ${cleared.join(", ")}`);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/gazebos/bookings/${booking.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resourceId,
          date: dateInput,
          startTime: startInput,
          endTime: endInput,
          ...(clientName.trim() && { clientName: clientName.trim() }),
          ...(clientPhone.trim() && { clientPhone: clientPhone.trim() }),
          ...(guestCount && { guestCount: parseInt(guestCount, 10) }),
        }),
      });
      const data = await res.json();
      if (data.success) {
        onSaved();
        router.refresh();
      } else {
        setError(data.error?.message ?? "Не удалось сохранить изменения");
      }
    } catch {
      setError("Не удалось сохранить изменения");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div
        className="absolute inset-0 bg-black/40 backdrop-blur-sm"
        onClick={onClose}
      />
      <div className="relative z-10 w-full max-w-sm rounded-2xl bg-white shadow-2xl p-5 mx-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-sm font-semibold text-zinc-900">
              Изменить бронь
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              {resourceName} · {formatDate(booking.startTime)}
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-zinc-400 hover:text-zinc-600 text-lg leading-none"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="edit-booking-resource" className="block text-xs font-medium text-zinc-500 mb-1">
                Беседка
              </label>
              <select
                id="edit-booking-resource"
                value={resourceId}
                onChange={(e) => setResourceId(e.target.value)}
                className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              >
                {/* Пока список не загрузился (или текущая беседка деактивирована) —
                    показываем то, что уже выбрано, чтобы select не был пустым. */}
                {!resources.some((r) => r.id === resourceId) && (
                  <option value={resourceId}>{resourceName}</option>
                )}
                {resources.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="edit-booking-date" className="block text-xs font-medium text-zinc-500 mb-1">
                Дата
              </label>
              <input
                id="edit-booking-date"
                type="date"
                value={dateInput}
                onChange={(e) => setDateInput(e.target.value)}
                className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-zinc-500 mb-1">
                Начало
              </label>
              <input
                type="time"
                value={startInput}
                onChange={(e) => setStartInput(e.target.value)}
                className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm font-semibold focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-500 mb-1">
                Конец
              </label>
              <input
                type="time"
                value={endInput}
                onChange={(e) => setEndInput(e.target.value)}
                className={`w-full rounded-lg border px-3 py-2 text-sm font-semibold focus:outline-none focus:ring-1 ${
                  validTime
                    ? "border-zinc-300 focus:border-blue-500 focus:ring-blue-500"
                    : "border-red-300 focus:border-red-500 focus:ring-red-500"
                }`}
              />
            </div>
          </div>

          {!validTime && (
            <p className="text-xs text-red-500">
              Проверьте время: начало должно быть раньше конца.
            </p>
          )}

          {estimate !== null && validTime && (
            <div className="rounded-lg bg-zinc-50 border border-zinc-100 px-3 py-2 flex items-center justify-between text-sm">
              <span className="text-zinc-600">{hours} ч</span>
              <span className="text-zinc-800">
                ≈ {estimate.toLocaleString("ru-RU")} ₽{" "}
                <span className="text-xs text-zinc-400">(пересчитается)</span>
              </span>
            </div>
          )}

          <input
            type="text"
            value={clientName}
            onChange={(e) => setClientName(e.target.value)}
            placeholder="Имя клиента"
            className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
          <input
            type="tel"
            value={clientPhone}
            onChange={(e) => setClientPhone(e.target.value)}
            placeholder="Телефон"
            className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
          <input
            type="number"
            value={guestCount}
            onChange={(e) => setGuestCount(e.target.value)}
            placeholder="Кол-во гостей"
            min="1"
            className="w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />

          {error && (
            <div className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700">
              {error}
            </div>
          )}

          <div className="flex gap-3 pt-1">
            <Button
              type="button"
              variant="secondary"
              onClick={onClose}
              className="flex-1"
            >
              Отмена
            </Button>
            <Button
              type="submit"
              disabled={submitting || !validTime}
              className="flex-1"
            >
              {submitting ? "Сохранение…" : "Сохранить"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
