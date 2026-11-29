"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ui/dialog";
import { PRIORITY_LABELS } from "@/modules/tasks/labels";
import { parseMoscowDateTime } from "@/lib/format";
export function CreateTaskDialog({
  boardId,
  categories,
  currentUserId,
  onClose,
}: {
  boardId: string;
  categories: { id: string; name: string }[];
  currentUserId: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState("");
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const data = new FormData(event.currentTarget);
    const dueDate = String(data.get("dueDate") ?? "");
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          boardId,
          title: data.get("title"),
          description: data.get("description"),
          priority: data.get("priority"),
          categoryId: data.get("category") || undefined,
          dueAt: dueDate
            ? parseMoscowDateTime(dueDate, "23:59").toISOString()
            : undefined,
          responsibleUserId: data.get("mine") ? currentUserId : undefined,
          reporterUserId: currentUserId,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(json.error?.message ?? "Не удалось создать задачу");
        return;
      }
      router.push(`/admin/tasks/${json.data.publicId}`);
      router.refresh();
      onClose();
    } catch {
      setError(
        "Нет связи с сервером. Проверьте подключение и повторите — поля сохранены.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const field =
    "min-h-11 w-full rounded-lg border border-zinc-300 p-3 text-base";
  return (
    <Dialog title="Новая задача" onClose={onClose} busy={busy}>
      <form onSubmit={submit} className="space-y-4">
        <label className="grid gap-1 text-sm">
          Название задачи
          <input
            data-autofocus
            name="title"
            required
            maxLength={200}
            className={field}
          />
        </label>
        <label className="grid gap-1 text-sm">
          Описание
          <textarea
            name="description"
            rows={3}
            maxLength={20000}
            className={field}
          />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm">
            Приоритет
            <select name="priority" className={field}>
              {Object.entries(PRIORITY_LABELS).map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            Срок (по Москве)
            <input name="dueDate" type="date" className={field} />
          </label>
        </div>
        <label className="grid gap-1 text-sm">
          Категория
          <select name="category" className={field}>
            <option value="">Без категории</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" name="mine" defaultChecked />
          Назначить меня ответственным
        </label>
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
        <button
          disabled={busy}
          className="min-h-11 w-full rounded-lg bg-blue-600 px-4 text-white disabled:opacity-50"
        >
          {busy ? "Создаём…" : "Создать задачу"}
        </button>
      </form>
    </Dialog>
  );
}
