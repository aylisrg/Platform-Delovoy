import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";
import { hasAdminSectionAccess, hasRole } from "@/lib/permissions";
import { listBoards, listCategories } from "@/modules/tasks/board-service";
import { prisma } from "@/lib/db";
import KanbanBoard from "./kanban-board";

export const metadata = { title: "Задачи — Деловой Парк" };

export default async function AdminTasksPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/auth/signin");
  const user = session.user;
  if (!hasRole(user, "ADMIN")) {
    const ok = await hasAdminSectionAccess(user.id, "tasks");
    if (!ok) redirect("/admin/forbidden");
  }

  const [boards, categories] = await Promise.all([listBoards(), listCategories()]);
  if (boards.length === 0) {
    return (
      <div className="p-6">
        <h1 className="mb-2 text-2xl font-semibold">Задачи</h1>
        <p className="text-sm text-gray-600">
          Доска задач пока не настроена. Обратитесь к администратору платформы.
        </p>
      </div>
    );
  }
  const board = boards.find((b) => b.isDefault) ?? boards[0];

  const tasks = await prisma.task.findMany({
    where: { boardId: board.id, deletedAt: null, ...(!hasRole(user, "ADMIN") ? { OR: [{ reporterUserId: user.id }, { assignees: { some: { userId: user.id } } }] } : {}) },
    // Только поля карточки: описания и контакты всех задач доске не нужны.
    select: {
      id: true,
      publicId: true,
      title: true,
      priority: true,
      labels: true,
      columnId: true,
      sortOrder: true,
      dueAt: true,
      reporterUserId: true,
      category: { select: { name: true, color: true } },
      assignees: { select: { userId: true, role: true, user: { select: { name: true } } } },
    },
    orderBy: [{ columnId: "asc" }, { sortOrder: "asc" }],
  });

  return (
    <KanbanBoard
      board={board}
      currentUserId={user.id}
      tasks={tasks.map((t) => ({
        id: t.id,
        publicId: t.publicId,
        title: t.title,
        priority: t.priority,
        labels: t.labels,
        columnId: t.columnId,
        sortOrder: t.sortOrder,
        dueAt: t.dueAt?.toISOString() ?? null,
        canWrite: hasRole(user, "ADMIN") || t.reporterUserId === user.id || t.assignees.some((a) => a.userId === user.id),
        category: t.category ? { name: t.category.name, color: t.category.color } : null,
        assignees: t.assignees.map((a) => ({
          userId: a.userId,
          role: a.role,
          name: a.user.name,
        })),
      }))}
      categories={categories.map((c) => ({ id: c.id, name: c.name, color: c.color }))}
    />
  );
}
