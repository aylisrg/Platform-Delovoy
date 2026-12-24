import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    task: { findUnique: vi.fn(), update: vi.fn(), count: vi.fn() },
    taskColumn: { findUnique: vi.fn() },
    taskComment: { findMany: vi.fn(), create: vi.fn() },
    taskEvent: { create: vi.fn() },
    auditLog: { create: vi.fn() },
    user: { findMany: vi.fn() },
  },
}));
vi.mock("../notify", () => ({ dispatchTaskEvent: vi.fn() }));
vi.mock("@/lib/logger", () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { prisma } from "@/lib/db";
import { createComment, listComments } from "../comments-service";
import { moveTaskToColumn } from "../service";

beforeEach(() => vi.resetAllMocks());

describe("упоминания", () => {
  it("ищет упомянутых только среди действующих сотрудников", async () => {
    vi.mocked(prisma.task.findUnique).mockResolvedValue({ id: "t", publicId: "T-1" } as never);
    vi.mocked(prisma.taskComment.create).mockResolvedValue({ id: "c" } as never);
    vi.mocked(prisma.user.findMany).mockResolvedValue([]);

    await createComment("T-1", { body: "@анна посмотри" }, { actorUserId: "a", actorRole: "ADMIN" });

    expect(vi.mocked(prisma.user.findMany).mock.calls[0][0]!.where).toEqual({
      id: { not: "a" },
      role: { in: ["SUPERADMIN", "ADMIN", "MANAGER"] },
      mergedIntoUserId: null,
    });
  });
});

describe("listComments", () => {
  const list = async (assignees: { userId: string; role: string }[]) => {
    vi.mocked(prisma.task.findUnique).mockResolvedValue({
      id: "t",
      reporterUserId: "u1",
      deletedAt: null,
      assignees,
    } as never);
    vi.mocked(prisma.taskComment.findMany).mockResolvedValue([]);
    await listComments("T-1", { actorUserId: "u1", actorRole: "MANAGER" });
    return vi.mocked(prisma.taskComment.findMany).mock.calls[0][0]!.where;
  };

  it("автор-исполнитель видит и внутренние комментарии", async () => {
    expect(await list([{ userId: "u1", role: "RESPONSIBLE" }])).toEqual({ taskId: "t" });
  });

  it("автор, который не исполнитель, видит только адресованные ему", async () => {
    expect(await list([{ userId: "u2", role: "RESPONSIBLE" }])).toEqual({
      taskId: "t",
      visibleToReporter: true,
    });
  });
});

describe("moveTaskToColumn", () => {
  it("возврат из завершающей колонки снимает дату закрытия", async () => {
    vi.mocked(prisma.task.findUnique).mockResolvedValue({
      id: "t",
      publicId: "T-1",
      boardId: "b",
      columnId: "done",
      closedAt: new Date("2026-12-01"),
      column: { isTerminal: true },
    } as never);
    vi.mocked(prisma.taskColumn.findUnique).mockResolvedValue({
      id: "work",
      boardId: "b",
      isTerminal: false,
      name: "В работе",
    } as never);
    vi.mocked(prisma.task.update).mockResolvedValue({ id: "t", publicId: "T-1" } as never);

    await moveTaskToColumn("T-1", { columnId: "work" }, { actorUserId: "a", actorRole: "ADMIN" });

    expect(vi.mocked(prisma.task.update).mock.calls[0][0].data).toMatchObject({ closedAt: null });
  });
});
