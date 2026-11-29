import { beforeEach, expect, it, vi } from "vitest";
vi.mock("@/lib/db", () => ({
  prisma: { task: { findUnique: vi.fn() }, user: { findMany: vi.fn() } },
}));
vi.mock("../notify", () => ({ dispatchTaskEvent: vi.fn() }));
vi.mock("@/lib/logger", () => ({ log: { info: vi.fn(), error: vi.fn() } }));
import { prisma } from "@/lib/db";
import { listTaskAssigneeOptions } from "../service";

beforeEach(() => vi.resetAllMocks());
it("does not expose the staff directory to a reporter without manage permission", async () => {
  vi.mocked(prisma.task.findUnique).mockResolvedValue({
    id: "task",
    deletedAt: null,
    reporterUserId: "reporter",
    assignees: [],
  } as never);
  expect(
    await listTaskAssigneeOptions("T-1", {
      actorUserId: "reporter",
      actorRole: "MANAGER",
    }),
  ).toEqual([]);
  expect(prisma.user.findMany).not.toHaveBeenCalled();
});
it("rejects a caller with no task access before querying staff", async () => {
  vi.mocked(prisma.task.findUnique).mockResolvedValue({
    id: "task",
    deletedAt: null,
    reporterUserId: "reporter",
    assignees: [],
  } as never);
  await expect(
    listTaskAssigneeOptions("T-1", {
      actorUserId: "outsider",
      actorRole: "MANAGER",
    }),
  ).rejects.toThrow("Нет доступа к задаче");
  expect(prisma.user.findMany).not.toHaveBeenCalled();
});
it("offers only minimal active staff identities to the responsible employee", async () => {
  vi.mocked(prisma.task.findUnique).mockResolvedValue({
    id: "task",
    deletedAt: null,
    reporterUserId: "reporter",
    assignees: [{ userId: "responsible", role: "RESPONSIBLE" }],
  } as never);
  vi.mocked(prisma.user.findMany).mockResolvedValue([
    { id: "colleague", name: "Коллега" },
  ] as never);
  expect(
    await listTaskAssigneeOptions("T-1", {
      actorUserId: "responsible",
      actorRole: "MANAGER",
    }),
  ).toEqual([{ id: "colleague", name: "Коллега" }]);
  expect(prisma.user.findMany).toHaveBeenCalledWith({
    where: {
      role: { in: ["SUPERADMIN", "ADMIN", "MANAGER"] },
      mergedIntoUserId: null,
    },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
});
