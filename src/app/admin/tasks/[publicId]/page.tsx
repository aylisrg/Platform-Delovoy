import { auth } from "@/lib/auth";
import { redirect, notFound } from "next/navigation";
import {
  getTaskByPublicId, listTaskAssigneeOptions,
} from "@/modules/tasks/service";
import { listEvents } from "@/modules/tasks/events-service";
import { listComments } from "@/modules/tasks/comments-service";
import { listBoards } from "@/modules/tasks/board-service";
import { TaskAccessError, TaskNotFoundError, canAccessTask } from "@/modules/tasks/access";
import TaskDetailClient from "./task-detail-client";

type Props = { params: Promise<{ publicId: string }> };

export default async function AdminTaskDetailPage({ params }: Props) {
  const session = await auth();
  if (!session?.user?.id) redirect("/auth/signin");
  const { publicId } = await params;

  let task: Awaited<ReturnType<typeof getTaskByPublicId>>;
  let events: Awaited<ReturnType<typeof listEvents>>;
  let comments: Awaited<ReturnType<typeof listComments>>;
  try {
    [task, events, comments] = await Promise.all([
      getTaskByPublicId(publicId, {
        actorUserId: session.user.id,
        actorRole: session.user.role,
      }),
      listEvents(publicId, {
        actorUserId: session.user.id,
        actorRole: session.user.role,
      }),
      listComments(publicId, {
        actorUserId: session.user.id,
        actorRole: session.user.role,
      }),
    ]);
  } catch (err) {
    if (err instanceof TaskNotFoundError) notFound();
    if (err instanceof TaskAccessError) redirect("/admin/forbidden");
    throw err;
  }

  const ctx = { actorUserId: session.user.id, actorRole: session.user.role };
  const [boards, people, canWrite] = await Promise.all([listBoards(), listTaskAssigneeOptions(publicId, ctx), canAccessTask(session.user.id, session.user.role, task.id, "write")]);
  const columns = boards.find((board) => board.id === task.boardId)?.columns ?? [];
  const externalContact = (task.externalContact ?? null) as Record<
    string,
    unknown
  > | null;
  const isAvito = externalContact?.source === "avito";
  const avitoChatId =
    isAvito && typeof externalContact?.avitoChatId === "string"
      ? (externalContact.avitoChatId as string)
      : null;
  const avitoItemUrl =
    isAvito && typeof externalContact?.itemUrl === "string"
      ? (externalContact.itemUrl as string)
      : null;

  return (
    <TaskDetailClient
      columns={columns.map((column) => ({ id: column.id, name: column.name }))}
      people={people}
      canWrite={canWrite}
      task={{
        id: task.id,
        publicId: task.publicId,
        title: task.title,
        description: task.description,
        priority: task.priority,
        source: task.source,
        column: { id: task.column.id, name: task.column.name },
        assignees: task.assignees.map((a) => ({
          userId: a.userId,
          role: a.role,
          name: a.user.name,
          email: a.user.email,
        })),
        labels: task.labels,
        createdAt: task.createdAt.toISOString(),
        avito: avitoChatId ? { chatId: avitoChatId, itemUrl: avitoItemUrl } : null,
      }}
      events={events.map((e) => ({
        id: e.id,
        kind: e.kind,
        actorName: e.actor?.name ?? null,
        createdAt: e.createdAt.toISOString(),
        metadata: e.metadata,
      }))}
      comments={comments.map((c) => ({
        id: c.id,
        body: c.body,
        authorUserId: c.authorUserId,
        visibleToReporter: c.visibleToReporter,
        createdAt: c.createdAt.toISOString(),
      }))}
    />
  );
}
