import { NextResponse } from "next/server";
import { EVENT_SOURCES } from "@/lib/event-sources";
import { log } from "@/lib/logger";
import { notificationsHealth } from "@/modules/notifications/health";

/**
 * GET /api/notifications/health
 *
 * Public health check for the Telegram notification pipeline.
 * Used by deploy smoke tests — returns 200 when everything is operational,
 * 503 when the bot token or admin chat is misconfigured/unreachable.
 *
 * ok=false does NOT mean the app is broken — notifications degrade gracefully.
 * The deploy pipeline treats this as a warning-only signal.
 */
export async function GET() {
  try {
    const health = await notificationsHealth();
    if (health.degraded) {
      // Флап терпим, но след оставляем: по этим WARNING видно, как часто рвётся
      // путь VPS → api.telegram.org (issue #708), без инцидента на каждый обрыв.
      void log.warn(EVENT_SOURCES.NOTIFICATIONS, health.degraded.reason, {
        flapStreak: health.degraded.flapStreak,
        failedProbes: health.degraded.failedProbes,
      });
    }
    return NextResponse.json(
      { success: true, data: health },
      { status: health.ok ? 200 : 503 }
    );
  } catch (error) {
    // Проба публичная: текст ошибки называет адрес базы, поэтому он только в журнале.
    console.error("[notifications/health]", error);
    return NextResponse.json(
      {
        success: false,
        data: { ok: false },
        error: "health check failed",
      },
      { status: 503 }
    );
  }
}
