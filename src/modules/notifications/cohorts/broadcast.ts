import { createHash } from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { dispatch } from "@/modules/notifications/dispatch/dispatcher";
import { SEGMENT_RESOLVERS, type SegmentKey } from "./segments";
import type { BroadcastInput } from "./validation";
import { log, logAudit } from "@/lib/logger";
import { EVENT_SOURCES } from "@/lib/event-sources";

export type BroadcastResult = {
  campaignId: string;
  total: number;
  sent: number;
  failed: number;
};

/** Повтор того же текста тому же сегменту в этом окне — случайный второй клик. */
export const BROADCAST_REPEAT_WINDOW_MS = 10 * 60_000;
/**
 * Рассылка, которая дольше этого срока «в процессе», прервана: её процесс
 * остановили (выкладка, перезапуск). Повтор тогда продолжает ту же кампанию.
 */
export const BROADCAST_STALLED_MS = 30 * 60_000;
const RESUME_WINDOW_MS = 24 * 60 * 60_000;

export class DuplicateBroadcastError extends Error {
  constructor() {
    super("Такая рассылка этому сегменту уже принята. Проверьте историю — повторять не нужно");
    this.name = "DuplicateBroadcastError";
  }
}

type BroadcastPayload = {
  title: string;
  body: string;
  actions?: Array<{ label: string; url?: string }>;
};

function fingerprint(segmentKey: string, payload: BroadcastPayload): string {
  const action = payload.actions?.[0];
  return createHash("sha256")
    .update(JSON.stringify([segmentKey, payload.title, payload.body, action?.label ?? "", action?.url ?? ""]))
    .digest("hex")
    .slice(0, 24);
}

/** Прерванная такая же рассылка (её продолжаем) или null; свежая — ошибка. */
async function findInterrupted(
  segmentKey: string,
  print: string
): Promise<{ id: string; status: string; createdAt: Date } | null> {
  const now = Date.now();
  const recent = await prisma.broadcastCampaign.findMany({
    where: { segmentKey, createdAt: { gte: new Date(now - RESUME_WINDOW_MS) } },
    orderBy: { createdAt: "desc" },
    select: { id: true, segmentKey: true, payload: true, status: true, createdAt: true },
  });
  const same = recent.find((c) => fingerprint(c.segmentKey, c.payload as BroadcastPayload) === print);
  if (!same) return null;

  const age = now - same.createdAt.getTime();
  if (same.status === "failed" || (same.status === "running" && age > BROADCAST_STALLED_MS)) return same;
  if (same.status === "running" || age < BROADCAST_REPEAT_WINDOW_MS) throw new DuplicateBroadcastError();
  return null;
}

/**
 * Создаёт кампанию сразу, а очередь получателей заполняет `run` — его зовут
 * после ответа: на большом сегменте запрос упирался в таймаут прокси, экран
 * показывал ошибку, и рассылку отправляли второй раз.
 */
export async function createBroadcast(
  input: BroadcastInput,
  createdBy: string
): Promise<{ campaign: BroadcastResult; run: () => Promise<BroadcastResult> }> {
  const payload: BroadcastPayload = {
    title: input.title,
    body: input.body,
    ...(input.ctaLabel && {
      actions: [{ label: input.ctaLabel, url: input.ctaUrl }],
    }),
  };
  const print = fingerprint(input.segmentKey, payload);
  const interrupted = await findInterrupted(input.segmentKey, print);

  const resolver = SEGMENT_RESOLVERS[input.segmentKey as SegmentKey];
  const userIds = await resolver(prisma);

  let campaignId: string;
  if (interrupted) {
    campaignId = interrupted.id;
    // Продолжает только один: новое время начала снимает признак «прервана»,
    // поэтому второй такой же запрос не найдёт прежнюю строку.
    const claimed = await prisma.broadcastCampaign.updateMany({
      where: { id: campaignId, status: interrupted.status, createdAt: interrupted.createdAt },
      data: { status: "running", total: userIds.length, createdAt: new Date() },
    });
    if (claimed.count === 0) throw new DuplicateBroadcastError();
  } else {
    try {
      const created = await prisma.broadcastCampaign.create({
        data: {
          // Два одновременных запроса получают один id — второй упрётся в ключ.
          id: `broadcast-${print}-${Math.floor(Date.now() / BROADCAST_REPEAT_WINDOW_MS)}`,
          segmentKey: input.segmentKey,
          eventType: "BROADCAST",
          payload,
          createdBy,
          total: userIds.length,
          status: "running",
        },
      });
      campaignId = created.id;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") throw new DuplicateBroadcastError();
      throw err;
    }
  }

  await logAudit(createdBy, "broadcast.create", "BroadcastCampaign", campaignId, {
    segmentKey: input.segmentKey,
    total: userIds.length,
    resumed: interrupted !== null,
  });

  return {
    campaign: { campaignId, total: userIds.length, sent: 0, failed: 0 },
    run: () => runBroadcast(campaignId, userIds, payload, interrupted !== null),
  };
}

async function runBroadcast(
  campaignId: string,
  userIds: string[],
  payload: BroadcastPayload,
  resumed: boolean
): Promise<BroadcastResult> {
  let sent = 0;
  let failed = 0;
  try {
    const queued = resumed
      ? new Set(
          (
            await prisma.outgoingNotification.findMany({
              where: { eventType: "BROADCAST", entityId: campaignId },
              select: { userId: true },
            })
          ).map((row) => row.userId)
        )
      : new Set<string>();

    for (const userId of userIds) {
      if (queued.has(userId)) {
        sent++;
        continue;
      }
      const outcome = await dispatch({
        userId,
        eventType: "BROADCAST",
        entityType: "BroadcastCampaign",
        entityId: campaignId,
        payload,
      });

      if (outcome.status === "queued" || outcome.status === "deferred") {
        sent++;
      } else {
        failed++;
      }

      // Persist progress incrementally
      await prisma.broadcastCampaign.update({
        where: { id: campaignId },
        data: { sent, failed },
      });
    }

    await prisma.broadcastCampaign.update({
      where: { id: campaignId },
      data: { status: "completed", sent, failed },
    });
  } catch (err) {
    // Ответ уже отдан: без статуса кампания навсегда осталась бы «в процессе».
    await log.error(
      EVENT_SOURCES.NOTIFICATIONS,
      `broadcast ${campaignId} interrupted: ${err instanceof Error ? err.message : String(err)}`,
      { campaignId, total: userIds.length, sent, failed }
    );
    await prisma.broadcastCampaign
      .update({ where: { id: campaignId }, data: { status: "failed", sent, failed } })
      .catch(() => {});
  }

  return { campaignId, total: userIds.length, sent, failed };
}

export async function getCampaigns(limit = 20) {
  return prisma.broadcastCampaign.findMany({
    orderBy: { createdAt: "desc" },
    take: limit,
  });
}
