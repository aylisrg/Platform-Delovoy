"use client";
import { useRef, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
/** No request is made until the operator sees the channel and destination. */
export function SendPreviewButton({
  destination,
  label,
  disabled,
  onSend,
}: {
  destination: string;
  label: string;
  disabled?: boolean;
  onSend: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  async function send() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await onSend();
      setOpen(false);
    } catch {
      setError("Не удалось отправить. Повторите попытку.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        className="min-h-11 rounded-lg border border-zinc-200 px-3 text-sm disabled:opacity-40"
      >
        Тест
      </button>
      {open && (
        <Dialog
          title="Тестовое уведомление"
          busy={busy}
          onClose={() => setOpen(false)}
        >
          <div className="space-y-4 text-sm">
            <p>
              <strong>Канал:</strong> Telegram
            </p>
            <p className="break-words">
              <strong>Получатель:</strong> {destination}
            </p>
            <p>
              <strong>Категория:</strong> {label}
            </p>
            <p className="rounded-lg bg-zinc-50 p-3">
              Получатель увидит тестовое сообщение для проверки доставки. Тест
              отправляется независимо от переключателя автоматических
              уведомлений.
            </p>
            {error && (
              <p role="alert" className="text-red-700">
                {error}
              </p>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={send}
              className="min-h-11 rounded-lg bg-blue-600 px-4 text-white"
            >
              {busy ? "Отправляем…" : "Отправить тест"}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
