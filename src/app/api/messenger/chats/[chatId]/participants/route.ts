import { type NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { apiForbidden, apiError, apiNotFound, apiResponse, apiUnauthorized } from "@/lib/api-response";
import { prisma } from "@/lib/db";
import { accessParticipantSelect, canAccessChat, canAddParticipantToChat } from "@/modules/messenger/access";
import { addParticipant, getParticipants } from "@/modules/messenger/service";
import { addParticipantSchema } from "@/modules/messenger/validation";

type Params = { params: Promise<{ chatId: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user) return apiUnauthorized();

  const { chatId } = await params;
  const chat = await prisma.chat.findUnique({
    where: { id: chatId },
    include: { participants: { select: accessParticipantSelect } },
  });
  if (!chat) return apiNotFound();

  const allowed = await canAccessChat(session.user, chat);
  if (!allowed) return apiForbidden();

  const participants = await getParticipants(chatId);
  return apiResponse(participants);
}

export async function POST(request: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user) return apiUnauthorized();

  const { chatId } = await params;
  const chat = await prisma.chat.findUnique({
    where: { id: chatId },
    include: { participants: { select: accessParticipantSelect } },
  });
  if (!chat) return apiNotFound();

  // Роль берём только у действующего участника: иначе удалённый из группы
  // администратор вернул бы себя сам.
  const myRole = chat.participants.find(
    (p) => p.userId === session.user.id && p.leftAt === null,
  )?.role;

  if (
    !(await canAccessChat(session.user, chat)) ||
    !canAddParticipantToChat(session.user, chat, myRole)
  ) {
    return apiForbidden();
  }

  const parsed = addParticipantSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return apiError("VALIDATION_ERROR", parsed.error.message, 422);

  // MEMBER в обращении — это его автор. Сотрудник с такой ролью сохранил бы
  // доступ после снятия раздела и исключения из команды.
  let role = parsed.data.role;
  if (chat.kind !== "GROUP") {
    const invited = await prisma.user.findUnique({
      where: { id: parsed.data.userId },
      select: { role: true },
    });
    if (!invited) return apiNotFound();
    if (invited.role !== "USER") role = "ADMIN";
  }

  await addParticipant(chatId, parsed.data.userId, role);
  const participants = await getParticipants(chatId);
  return apiResponse(participants, undefined, 201);
}
