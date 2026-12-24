import { type NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getAuthState } from "@/lib/session-revocation";
import {
  subscribeUserEvents,
  subscribeChatEvents,
  subscribeStaffChatEvents,
  type UserBrowserEvent,
} from "@/lib/user-events";
import { markOnline, markOffline } from "@/lib/realtime/presence";
import { createSseResponse, type SseHandle } from "@/lib/realtime/sse";
import {
  accessParticipantSelect,
  getStaffChatKinds,
  isChatVisible,
} from "@/modules/messenger/access";
import { randomUUID } from "crypto";

/** Больше чатов одновременно интерфейс не открывает. */
const MAX_CHATS_PER_STREAM = 50;

/**
 * GET /api/webapp/events/stream — SSE for the messenger (клиенты и сотрудники).
 *
 * Query params:
 *   chats=id1,id2,...  — subscribe to typing/read-receipt events for specific chats
 *
 * Events delivered:
 *   message.created (participant channel; у сотрудника — ещё канал его обращений)
 *   message.edited, message.deleted, typing, read (chat channel)
 */
export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return new Response("Unauthorized", { status: 401 });
  }

  const { id: userId, role } = session.user;
  const connId = randomUUID();

  const requestedChatIds = [
    ...new Set(
      (request.nextUrl.searchParams.get("chats") ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ].slice(0, MAX_CHATS_PER_STREAM);

  // Канал → отписка: на keepalive сверяем с актуальными правами.
  const subscriptions = new Map<string, () => void>();
  let sessionVersion: number | null = null;

  async function syncSubscriptions(sse: SseHandle): Promise<void> {
    // Поток живёт часами, а cookie проверяется один раз при подключении:
    // отозванную сессию закрываем, клиент переподключится со свежими правами.
    const state = await getAuthState(userId);
    if (state === null || (state !== "unavailable" && state.merged)) return sse.close();
    if (state !== "unavailable") {
      if (sessionVersion !== null && sessionVersion !== state.sessionVersion) return sse.close();
      sessionVersion = state.sessionVersion;
    }

    const staffKinds = role === "USER" ? [] : await getStaffChatKinds(userId);
    const chats =
      requestedChatIds.length > 0
        ? await prisma.chat.findMany({
            where: { id: { in: requestedChatIds } },
            select: {
              id: true,
              kind: true,
              participants: { where: { userId }, select: accessParticipantSelect },
            },
          })
        : [];

    const send = (event: UserBrowserEvent) => sse.sendEvent(event);
    const wanted = new Map<string, () => () => void>();
    for (const kind of staffKinds) {
      wanted.set(`staff:${kind}`, () => subscribeStaffChatEvents(kind, send));
    }
    for (const chat of chats) {
      if (!isChatVisible({ id: userId, role }, chat, staffKinds)) continue;
      wanted.set(`chat:${chat.id}`, () => subscribeChatEvents(chat.id, send));
    }

    for (const [key, unsubscribe] of subscriptions) {
      if (wanted.has(key)) continue;
      unsubscribe();
      subscriptions.delete(key);
    }
    for (const [key, open] of wanted) {
      if (subscriptions.has(key)) continue;
      const unsubscribe = open();
      subscriptions.set(key, unsubscribe);
      sse.addCleanup(unsubscribe);
    }
  }

  return createSseResponse({
    signal: request.signal,
    connectionKey: `user:${userId}`,
    async onStart(sse) {
      await markOnline(userId, connId);

      // Subscribe to user's personal channel (new messages across all chats).
      sse.addCleanup(subscribeUserEvents(userId, (event) => sse.sendEvent(event)));

      await syncSubscriptions(sse);
    },
    async onKeepalive(sse) {
      await markOnline(userId, connId);
      await syncSubscriptions(sse);
    },
    onClose: () => markOffline(userId, connId),
  });
}

export const dynamic = "force-dynamic";
