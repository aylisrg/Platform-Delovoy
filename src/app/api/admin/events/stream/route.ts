import { type NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { subscribeAdminEvents } from "@/lib/admin-events";
import { getUserAdminAccess } from "@/lib/permissions";
import { markAdminOnline, markAdminOffline } from "@/lib/realtime/presence";
import { createSseResponse, type SseHandle } from "@/lib/realtime/sse";
import { randomUUID } from "crypto";

/**
 * GET /api/admin/events/stream — SSE endpoint for real-time admin notifications.
 *
 * Only SUPERADMIN and MANAGER users can connect. Events are filtered
 * by the user's admin section permissions (e.g., a gazebos manager
 * only receives gazebos events).
 */
export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return new Response("Unauthorized", { status: 401 });
  }

  const { role } = session.user;
  if (role !== "SUPERADMIN" && role !== "ADMIN" && role !== "MANAGER") {
    return new Response("Forbidden", { status: 403 });
  }

  const userId = session.user.id;
  let access = await getUserAdminAccess(userId);
  const connId = randomUUID();

  // Поток живёт часами: снятый раздел или исключение из команды должны
  // действовать и на уже открытую вкладку.
  async function recheckAccess(sse: SseHandle): Promise<void> {
    access = await getUserAdminAccess(userId);
    if (access.role === null || access.role === "USER") sse.close();
  }

  return createSseResponse({
    signal: request.signal,
    connectionKey: `admin:${userId}`,
    async onStart(sse) {
      await markAdminOnline(userId, connId);

      sse.addCleanup(
        subscribeAdminEvents((event) => {
          // Filter events by manager's allowed sections
          if (access.role !== "SUPERADMIN" && !access.sections.includes(event.moduleSlug)) {
            return;
          }
          sse.sendEvent(event);
        })
      );
    },
    async onKeepalive(sse) {
      await markAdminOnline(userId, connId);
      await recheckAccess(sse);
    },
    onClose: () => markAdminOffline(userId, connId),
  });
}

// Force dynamic rendering (SSE cannot be static)
export const dynamic = "force-dynamic";
