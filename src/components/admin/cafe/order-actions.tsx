"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ui/dialog";
import type { OrderStatus } from "@prisma/client";

type Props = { orderId: string; currentStatus: OrderStatus; paidOnline: boolean };
export function OrderActions({ orderId, currentStatus, paidOnline }: Props) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(false);
  async function updateStatus(status: OrderStatus) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/cafe/orders/${orderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(json.error?.message ?? "Не удалось обновить заказ");
        return;
      }
      setConfirmCancel(false);
      router.refresh();
    } catch {
      setError("Не удалось связаться с сервером. Повторите действие.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  if (currentStatus === "CANCELLED" || currentStatus === "DELIVERED")
    return null;
  const next: { status: OrderStatus; label: string } =
    currentStatus === "NEW"
      ? { status: "PREPARING", label: "Начать готовить" }
      : currentStatus === "PREPARING"
        ? { status: "READY", label: "Заказ готов" }
        : { status: "DELIVERED", label: "Выдать заказ" };
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        <button
          disabled={busy}
          onClick={() => updateStatus(next.status)}
          className="min-h-11 rounded-lg bg-blue-600 px-4 text-sm font-medium text-white disabled:opacity-50"
        >
          {busy ? "Сохраняем…" : next.label}
        </button>
        {/* Готовый заказ сервер отменить не даёт — кнопка вела бы к ошибке. */}
        {currentStatus !== "READY" && (
          <button
            disabled={busy}
            onClick={() => {
              setError("");
              setConfirmCancel(true);
            }}
            className="min-h-11 rounded-lg border border-red-200 px-4 text-sm text-red-700"
          >
            Отменить
          </button>
        )}
      </div>
      {!confirmCancel && error && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          {error}
        </p>
      )}
      {confirmCancel && (
        <Dialog
          title="Отменить заказ?"
          busy={busy}
          onClose={() => setConfirmCancel(false)}
        >
          <p className="mb-4">
            Заказ №{orderId.slice(-6).toUpperCase()} будет отменён.
          </p>
          {paidOnline && (
            <p className="mb-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
              Заказ оплачен онлайн. Отмена деньги не возвращает — возврат
              отдельно оформляет суперадмин в разделе «Платежи».
            </p>
          )}
          {error && (
            <p role="alert" className="mb-3 text-red-700">
              {error}
            </p>
          )}
          <button
            disabled={busy}
            onClick={() => updateStatus("CANCELLED")}
            className="min-h-11 rounded-lg bg-red-700 px-4 text-white"
          >
            {busy ? "Отменяем…" : "Отменить заказ"}
          </button>
        </Dialog>
      )}
    </div>
  );
}
