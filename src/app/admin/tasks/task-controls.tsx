"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
export function TaskControls({
  publicId,
  columnId,
  columns,
  people,
  responsibleId,
  canWrite,
}: {
  publicId: string;
  columnId: string;
  columns: { id: string; name: string }[];
  people: { id: string; name: string | null }[];
  responsibleId: string;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  async function change(endpoint: string, body: object) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/tasks/${publicId}/${endpoint}`, {
        method: endpoint === "column" ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(json.error?.message ?? "Изменение не сохранено");
        return;
      }
      router.refresh();
    } catch {
      setError("Нет связи с сервером. Изменение не сохранено.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  if (!canWrite) return null;
  return (
    <div className="mb-5 space-y-3">
      <label className="grid gap-1">
        Статус
        <select
          disabled={busy}
          value={columnId}
          onChange={(e) => change("column", { columnId: e.target.value })}
          className="min-h-11 w-full rounded-lg border p-2"
        >
          {columns.map((col) => (
            <option key={col.id} value={col.id}>
              {col.name}
            </option>
          ))}
        </select>
      </label>
      {people.length > 0 && (
        <label className="grid gap-1">
          Ответственный
          <select
            disabled={busy}
            value={responsibleId}
            onChange={(e) =>
              change("assignees", {
                userId: e.target.value,
                role: "RESPONSIBLE",
                demoteCurrent: true,
              })
            }
            className="min-h-11 w-full rounded-lg border p-2"
          >
            <option value="" disabled>
              Выберите сотрудника
            </option>
            {people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name ?? "Сотрудник без имени"}
              </option>
            ))}
          </select>
          <span className="text-xs text-zinc-500">
            При замене прежний ответственный останется соисполнителем.
          </span>
        </label>
      )}
      {busy && (
        <p role="status" className="text-sm text-zinc-500">
          Сохраняем…
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
