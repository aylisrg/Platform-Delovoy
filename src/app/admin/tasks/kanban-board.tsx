"use client";
import { useMemo, useState, useEffect, useRef } from "react";
import {
  DndContext,
  DragEndEvent,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import Link from "next/link";
import { useUrlState, updateUrlState } from "@/hooks/use-url-state";
import { PRIORITY_LABELS, ASSIGNEE_LABELS } from "@/modules/tasks/labels";
import { formatDate, toISODate } from "@/lib/format";
import { CreateTaskDialog } from "./create-task-dialog";

type Column = {
  id: string;
  name: string;
  color: string;
  sortOrder: number;
  isTerminal: boolean;
  wipLimit: number | null;
};

type Card = {
  id: string;
  publicId: string;
  title: string;
  priority: string;
  labels: string[];
  columnId: string;
  sortOrder: number;
  dueAt: string | null;
  canWrite: boolean;
  category: { name: string; color: string } | null;
  assignees: { userId: string; role: string; name: string | null }[];
};

type Props = {
  board: { id: string; name: string; columns: Column[] };
  tasks: Card[];
  currentUserId: string;
  categories: { id: string; name: string; color: string }[];
};

export default function KanbanBoard({
  board,
  tasks: initial,
  categories,
  currentUserId,
}: Props) {
  const [tasks, setTasks] = useState<Card[]>(initial);
  const query = useUrlState();
  const search = query.get("q") ?? "";
  const mine = query.get("mine") === "1";
  const overdue = query.get("overdue") === "1";
  const assignee = query.get("assignee") ?? "";
  const due = query.get("due") ?? "";
  const listView = query.get("view") === "list";
  const [create, setCreate] = useState(false);
  const [error, setError] = useState("");
  const [moving, setMoving] = useState<string | null>(null);
  const pending = useRef(false);
  useEffect(() => setTasks(initial), [initial]);
  const people = Array.from(
    new Map(
      tasks.flatMap((task) =>
        task.assignees.map((person) => [person.userId, person] as const),
      ),
    ).values(),
  );
  const filtered = tasks.filter((task) => {
    const terminal = board.columns.find(
      (col) => col.id === task.columnId,
    )?.isTerminal;
    return (
      `${task.publicId} ${task.title}`
        .toLowerCase()
        .includes(search.toLowerCase()) &&
      (!mine ||
        task.assignees.some((person) => person.userId === currentUserId)) &&
      (!assignee ||
        task.assignees.some((person) => person.userId === assignee)) &&
      (!due || (task.dueAt && toISODate(task.dueAt) <= due)) &&
      (!overdue ||
        (!terminal && task.dueAt && new Date(task.dueAt) < new Date()))
    );
  });
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const grouped = useMemo(() => {
    const map: Record<string, Card[]> = {};
    for (const c of board.columns) map[c.id] = [];
    for (const t of filtered) {
      (map[t.columnId] ??= []).push(t);
    }
    for (const k of Object.keys(map)) {
      map[k].sort((a, b) => a.sortOrder - b.sortOrder);
    }
    return map;
  }, [filtered, board.columns]);

  async function onDragEnd(e: DragEndEvent) {
    const taskId = String(e.active.id);
    const overId = e.over?.id ? String(e.over.id) : null;
    if (!overId) return;
    const targetColumnId = overId.startsWith("col:") ? overId.slice(4) : null;
    if (!targetColumnId) return;
    const card = tasks.find((t) => t.id === taskId);
    if (!card) return;
    if (card.columnId === targetColumnId) return;

    await move(card, targetColumnId);
  }
  async function move(card: Card, columnId: string) {
    if (pending.current || !card.canWrite || card.columnId === columnId) return;
    pending.current = true;
    setMoving(card.id);
    setError("");
    try {
      const res = await fetch(`/api/tasks/${card.publicId}/column`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ columnId, sortOrder: Date.now() }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setError(
          json.error?.message ??
            "Не удалось изменить статус. Повторите действие.",
        );
        return;
      }
      setTasks((items) =>
        items.map((item) =>
          item.id === card.id ? { ...item, columnId } : item,
        ),
      );
    } catch {
      setError("Нет связи с сервером. Статус задачи не изменён.");
    } finally {
      pending.current = false;
      setMoving(null);
    }
  }

  return (
    <div className="min-w-0 p-4 lg:p-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{board.name}</h1>
        <button
          className="min-h-11 rounded-lg bg-blue-600 px-4 text-sm font-medium text-white"
          onClick={() => setCreate(true)}
        >
          + Новая задача
        </button>
      </div>
      {create && (
        <CreateTaskDialog
          boardId={board.id}
          categories={categories}
          currentUserId={currentUserId}
          onClose={() => setCreate(false)}
        />
      )}
      <div className="mb-4 grid grid-cols-2 gap-3 xl:flex xl:flex-wrap xl:items-end">
        <label className="col-span-2 grid min-w-0 flex-1 gap-1 text-sm xl:min-w-48">
          Поиск задач
          <input
            type="search"
            value={search}
            onChange={(e) => updateUrlState({ q: e.target.value }, true)}
            placeholder="Название или номер"
            className="min-h-11 min-w-0 rounded-lg border p-2"
          />
        </label>
        <label className="col-span-2 grid min-w-0 gap-1 text-sm sm:col-span-1">
          Участник
          <select
            value={assignee}
            onChange={(e) => updateUrlState({ assignee: e.target.value })}
            className="min-h-11 max-w-full rounded-lg border p-2"
          >
            <option value="">Все</option>
            {people.map((person) => (
              <option key={person.userId} value={person.userId}>
                {person.name ?? "Без имени"}
              </option>
            ))}
          </select>
        </label>
        <label className="col-span-2 grid min-w-0 gap-1 text-sm sm:col-span-1">
          Срок до
          <input
            type="date"
            value={due}
            onChange={(e) => updateUrlState({ due: e.target.value })}
            className="min-h-11 rounded-lg border p-2"
          />
        </label>
        <button
          aria-pressed={mine}
          onClick={() => updateUrlState({ mine: mine ? null : "1" })}
          className={`min-h-11 rounded-lg border px-3 text-sm ${mine ? "bg-blue-100 text-blue-900" : "bg-white"}`}
        >
          Мои
        </button>
        <button
          aria-pressed={overdue}
          onClick={() => updateUrlState({ overdue: overdue ? null : "1" })}
          className={`min-h-11 rounded-lg border px-3 text-sm ${overdue ? "bg-red-100 text-red-900" : "bg-white"}`}
        >
          Просроченные
        </button>
        <button
          onClick={() => updateUrlState({ view: listView ? null : "list" })}
          className="hidden min-h-11 rounded-lg border px-3 text-sm md:block"
        >
          {listView ? "Показать доску" : "Показать списком"}
        </button>
      </div>
      <p className="mb-3 text-sm text-zinc-600">
        Найдено задач: {filtered.length}. Статус можно изменить в карточке.
      </p>
      {error && (
        <p
          role="alert"
          className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700"
        >
          {error}
        </p>
      )}
      <DndContext sensors={sensors} onDragEnd={onDragEnd}>
        <div
          className={`flex flex-col gap-3 pb-4 ${listView ? "" : "md:flex-row md:overflow-x-auto"}`}
        >
          {board.columns.map((col) => (
            <Column
              key={col.id}
              column={col}
              cards={grouped[col.id] ?? []}
              columns={board.columns}
              onMove={move}
              moving={moving}
              listView={listView}
            />
          ))}
        </div>
      </DndContext>
    </div>
  );
}

function Column({
  column,
  cards,
  columns,
  onMove,
  moving,
  listView,
}: {
  column: Column;
  cards: Card[];
  columns: Column[];
  onMove: (card: Card, columnId: string) => void;
  moving: string | null;
  listView: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `col:${column.id}` });
  const overLimit = column.wipLimit !== null && cards.length >= column.wipLimit;
  return (
    <div
      ref={setNodeRef}
      className={`flex w-full min-w-0 flex-shrink-0 flex-col ${listView ? "" : "md:w-72"} rounded-md border bg-white ${
        isOver ? "border-blue-400" : "border-gray-200"
      }`}
    >
      <header className="border-b border-gray-100 p-3">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <span
              className="inline-block h-3 w-3 rounded-full"
              style={{ background: column.color }}
            />
            {column.name}
          </h2>
          <span
            className={`text-xs ${overLimit ? "font-bold text-red-600" : "text-gray-500"}`}
          >
            {cards.length}
            {column.wipLimit !== null ? `/${column.wipLimit}` : ""}
          </span>
        </div>
      </header>
      <div className="flex flex-1 flex-col gap-2 p-2">
        {cards.map((c) => (
          <Card
            key={c.id}
            card={c}
            columns={columns}
            onMove={onMove}
            busy={moving !== null}
          />
        ))}
      </div>
    </div>
  );
}

function Card({
  card,
  columns,
  onMove,
  busy,
}: {
  card: Card;
  columns: Column[];
  onMove: (card: Card, columnId: string) => void;
  busy: boolean;
}) {
  const query = useUrlState();
  const href = `/admin/tasks/${card.publicId}?returnTo=${encodeURIComponent(`/admin/tasks${query.size ? `?${query}` : ""}`)}`;
  const { attributes, listeners, setNodeRef, transform, isDragging } =
    useDraggable({
      id: card.id,
      disabled: busy || !card.canWrite,
    });
  const style = transform
    ? {
        transform: `translate3d(${transform.x}px, ${transform.y}px, 0)`,
        opacity: isDragging ? 0.5 : 1,
      }
    : undefined;
  return (
    <div
      ref={setNodeRef}
      style={style}
      className="rounded-md border border-gray-200 bg-white p-2 shadow-sm hover:shadow"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href={href}
          onClick={(e) => e.stopPropagation()}
          className="font-mono text-xs text-gray-500"
        >
          {card.publicId}
        </Link>
        {card.priority !== "NONE" && (
          <span
            className={`rounded px-1.5 text-[10px] ${
              card.priority === "CRITICAL"
                ? "bg-red-100 text-red-700"
                : card.priority === "HIGH"
                  ? "bg-orange-100 text-orange-700"
                  : "bg-gray-100 text-gray-700"
            }`}
          >
            {PRIORITY_LABELS[card.priority] ?? card.priority}
          </span>
        )}
      </div>
      <Link
        href={href}
        className="mt-2 block break-words text-sm font-medium text-zinc-900 hover:underline"
      >
        {card.title}
      </Link>
      {card.dueAt && (
        <p className="mt-2 text-xs text-zinc-600">
          Срок: {formatDate(card.dueAt)}
        </p>
      )}
      {card.category && (
        <div className="mt-1">
          <span
            className="inline-block rounded px-1.5 py-0.5 text-[10px]"
            style={{
              background: `${card.category.color}33`,
              color: card.category.color,
            }}
          >
            {card.category.name}
          </span>
        </div>
      )}
      <p className="mt-2 break-words text-xs text-zinc-600">Ответственный: {card.assignees.find((person) => person.role === "RESPONSIBLE")?.name ?? "не назначен"}</p>
      {card.assignees.length > 0 && (
        <div className="mt-1 flex gap-1">
          {card.assignees.slice(0, 3).map((a) => (
            <span
              key={a.userId}
              title={`${a.name ?? "?"} · ${ASSIGNEE_LABELS[a.role] ?? a.role}`}
              className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-blue-100 text-[10px] text-blue-800"
            >
              {(a.name ?? "?").slice(0, 1).toUpperCase()}
            </span>
          ))}
        </div>
      )}
      <label className="mt-3 grid gap-1 text-xs text-zinc-600">
        Статус задачи
        <select
          aria-label={`Статус ${card.publicId}`}
          disabled={busy || !card.canWrite}
          value={card.columnId}
          onChange={(e) => onMove(card, e.target.value)}
          className="min-h-11 w-full rounded-lg border border-zinc-200 bg-white px-2 text-sm text-zinc-900"
        >
          {columns.map((column) => (
            <option key={column.id} value={column.id}>
              {column.name}
            </option>
          ))}
        </select>
      </label>
      {card.canWrite && (
        <button
          {...attributes}
          {...listeners}
          disabled={busy}
          aria-label={`Перетащить ${card.publicId}`}
          className="mt-1 hidden min-h-8 w-full cursor-grab touch-none text-xs text-zinc-500 md:block"
        >
          ⠿ Перетащить
        </button>
      )}
    </div>
  );
}
