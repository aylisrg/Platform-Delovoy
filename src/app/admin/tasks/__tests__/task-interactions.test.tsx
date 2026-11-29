// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import KanbanBoard from "../kanban-board";
import TaskDetailClient from "../[publicId]/task-detail-client";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/components/admin/avito-reply-form", () => ({
  AvitoReplyForm: () => null,
}));
beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});
const columns = [
  {
    id: "todo",
    name: "Новые",
    color: "#999",
    sortOrder: 0,
    isTerminal: false,
    wipLimit: null,
  },
  {
    id: "done",
    name: "Готово",
    color: "#090",
    sortOrder: 1,
    isTerminal: true,
    wipLimit: null,
  },
];
it("changes status without dragging and keeps original status after an error", async () => {
  vi.mocked(fetch).mockRejectedValue(new Error("offline"));
  render(
    <KanbanBoard
      board={{ id: "board", name: "Задачи", columns }}
      tasks={[
        {
          id: "1",
          publicId: "TASK-1",
          title: "Подготовить площадку",
          priority: "HIGH",
          labels: [],
          columnId: "todo",
          sortOrder: 0,
          dueAt: null,
          canWrite: true,
          category: null,
          assignees: [],
        },
      ]}
      categories={[]}
      currentUserId="admin"
    />,
  );
  fireEvent.change(screen.getByLabelText("Статус TASK-1"), {
    target: { value: "done" },
  });
  await screen.findByText(/Статус задачи не изменён/);
  expect(
    (screen.getByLabelText("Статус TASK-1") as HTMLSelectElement).value,
  ).toBe("todo");
  expect(
    JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)).columnId,
  ).toBe("done");
});
it("preserves a failed comment and its visibility choice", async () => {
  vi.mocked(fetch).mockResolvedValue({
    ok: false,
    json: async () => ({
      success: false,
      error: { message: "Не удалось сохранить комментарий" },
    }),
  } as Response);
  render(
    <TaskDetailClient
      task={{
        id: "1",
        publicId: "TASK-1",
        title: "Задача",
        description: null,
        priority: "NONE",
        source: "WEB",
        column: columns[0],
        assignees: [],
        labels: [],
        createdAt: "2026-11-29",
        avito: null,
      }}
      events={[]}
      comments={[]}
      columns={columns}
      people={[]}
      canWrite
    />,
  );
  fireEvent.change(screen.getByLabelText("Новый комментарий"), {
    target: { value: "Нужен доступ в помещение" },
  });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
  await screen.findByText("Не удалось сохранить комментарий");
  expect(
    (screen.getByLabelText("Новый комментарий") as HTMLTextAreaElement).value,
  ).toBe("Нужен доступ в помещение");
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
});
