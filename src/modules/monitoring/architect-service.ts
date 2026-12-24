import { prisma } from "@/lib/db";
import { redis, redisAvailable } from "@/lib/redis";
import { logAudit, log } from "@/lib/logger";
import { toISODate } from "@/lib/format";
import { moscowDayRange } from "@/lib/moscow-day-range";
import { getEventStats } from "./service";
import type {
  HealthStatus,
  ModuleMapEntry,
  AggregateAnalytics,
  AuditLogEntry,
  AuditFilter,
  AnalyticsFilter,
  ModuleConfigPatch,
} from "./architect-types";

export class ArchitectError extends Error {
  constructor(
    message: string,
    public readonly code: string
  ) {
    super(message);
    this.name = "ArchitectError";
  }
}

// ─── System Map ──────────────────────────────────────────────────────────────

// Эти проверки закрыты сессией: запрос сервера к самому себе получал 401, и
// работающий модуль показывался недоступным. Спрашиваем их напрямую.
const PRIVATE_HEALTH: Record<string, () => Promise<unknown>> = {
  management: async () => (await import("@/modules/management/service")).getHealth(),
  sauna: async () => (await import("@/modules/sauna/health")).getSaunaHealth(),
  telephony: async () => (await import("@/modules/telephony/service")).getTelephonyHealth(),
  payments: async () => {
    const res = await (await import("@/app/api/payments/health/route")).GET();
    if (!res.ok) throw new Error(`payments health: ${res.status}`);
    return res.json();
  },
};

/** Форматы проб разные: с обёрткой `data` и без, `healthy`, `ok` или `ok: true`. */
function parseHealth(body: unknown): { status: HealthStatus; metrics: Record<string, unknown> } {
  const root = (body ?? {}) as Record<string, unknown>;
  const data = (root.data ?? root) as Record<string, unknown>;
  const raw = data.status ?? (data.ok === true ? "ok" : undefined);
  const status: HealthStatus =
    raw === "healthy" || raw === "ok"
      ? "healthy"
      : raw === "degraded" || raw === "stub"
        ? "degraded"
        : "unhealthy";
  // Карточка печатает значения строкой: вложенный { status } показываем его статусом.
  const metrics = Object.fromEntries(
    Object.entries({ ...(data.checks as object), ...(data.metrics as object) }).map(([key, value]) => [
      key,
      value && typeof value === "object" ? ((value as { status?: unknown }).status ?? JSON.stringify(value)) : value,
    ])
  );
  return { status, metrics };
}

async function fetchModuleHealth(
  slug: string
): Promise<{ status: HealthStatus; metrics: Record<string, unknown> }> {
  const direct = PRIVATE_HEALTH[slug];
  if (direct) {
    try {
      return parseHealth(await direct());
    } catch {
      return { status: "unhealthy", metrics: {} };
    }
  }

  const baseUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
  try {
    const res = await fetch(`${baseUrl}/api/${slug}/health`, {
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
    if (!res.ok) {
      return { status: "unhealthy", metrics: { httpStatus: res.status } };
    }
    return parseHealth(await res.json());
  } catch {
    return { status: "offline", metrics: {} };
  }
}

const SYSTEM_MAP_CACHE_KEY = "monitoring:system-map";
const SYSTEM_MAP_CACHE_TTL = 30; // seconds
const HEALTH_PROBE_BATCH_SIZE = 3;

/**
 * Run an async mapper over `items` in sequential batches of `size`.
 * Каждый батч выполняется параллельно (Promise.all), но следующий батч
 * стартует только после завершения предыдущего — так одновременно
 * летит не более `size` health-проб, а не ~25 сразу против самого app.
 */
async function mapInBatches<T, R>(
  items: T[],
  size: number,
  mapper: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    const batch = items.slice(i, i + size);
    const batchResults = await Promise.all(batch.map(mapper));
    results.push(...batchResults);
  }
  return results;
}

async function computeSystemMap(): Promise<ModuleMapEntry[]> {
  const modules = await prisma.module.findMany({
    orderBy: { name: "asc" },
  });

  return mapInBatches(modules, HEALTH_PROBE_BATCH_SIZE, async (mod) => {
    const lastChecked = new Date().toISOString();
    if (!mod.isActive) {
      return {
        id: mod.id,
        slug: mod.slug,
        name: mod.name,
        description: mod.description,
        isActive: false,
        healthStatus: "offline" as HealthStatus,
        metrics: {},
        lastChecked,
      };
    }
    const { status, metrics } = await fetchModuleHealth(mod.slug);
    return {
      id: mod.id,
      slug: mod.slug,
      name: mod.name,
      description: mod.description,
      isActive: mod.isActive,
      healthStatus: status,
      metrics,
      lastChecked,
    };
  });
}

export async function getSystemMap(): Promise<ModuleMapEntry[]> {
  // Snapshot cache: избегаем HTTP fan-out против самого app на каждый запрос.
  if (redisAvailable) {
    try {
      const cached = await redis.get(SYSTEM_MAP_CACHE_KEY);
      if (cached) {
        return JSON.parse(cached) as ModuleMapEntry[];
      }
    } catch {
      // Cache read failed — fail-open to live compute.
    }
  }

  const results = await computeSystemMap();

  if (redisAvailable) {
    try {
      await redis.setex(
        SYSTEM_MAP_CACHE_KEY,
        SYSTEM_MAP_CACHE_TTL,
        JSON.stringify(results)
      );
    } catch {
      // Cache write failed — result is still returned live.
    }
  }

  return results;
}

// ─── Analytics ───────────────────────────────────────────────────────────────

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86_400_000);
}

export async function getAggregateAnalytics(
  filter: AnalyticsFilter = {}
): Promise<AggregateAnalytics> {
  const now = new Date();

  // Сутки московские. `Booking.date` и `endDate` — календарные даты полуночью
  // UTC, `Order.createdAt` — момент времени: границы у них разные.
  const today = toISODate(now);
  const todayDate = new Date(today);
  const tomorrowDate = addDays(todayDate, 1);
  const weekAgoDate = addDays(todayDate, -7);
  const todayMoments = moscowDayRange(today);
  const weekMoments = moscowDayRange(toISODate(weekAgoDate));

  const [
    bookingsTodayTotal,
    bookingsWeekGroups,
    ordersTodayCount,
    ordersTodayAgg,
    ordersWeekAgg,
    activeContractsCount,
    contractsRevenueAgg,
    totalOffices,
    occupiedOffices,
    expiringContracts,
    eventStats,
  ] = await Promise.all([
    prisma.booking.count({
      where: {
        date: { gte: todayDate, lt: tomorrowDate },
        status: { not: "CANCELLED" },
        deletedAt: null,
      },
    }),
    prisma.booking.groupBy({
      by: ["moduleSlug"],
      where: {
        date: {
          gte: filter.dateFrom ? new Date(filter.dateFrom) : weekAgoDate,
          lt: filter.dateTo ? addDays(new Date(filter.dateTo), 1) : tomorrowDate,
        },
        status: { not: "CANCELLED" },
        deletedAt: null,
      },
      _count: { id: true },
    }),
    prisma.order.count({
      where: {
        createdAt: todayMoments,
        status: { not: "CANCELLED" },
        deletedAt: null,
      },
    }),
    prisma.order.aggregate({
      where: {
        createdAt: todayMoments,
        status: { not: "CANCELLED" },
        deletedAt: null,
      },
      _sum: { totalAmount: true },
    }),
    prisma.order.aggregate({
      where: {
        createdAt: weekMoments,
        status: { not: "CANCELLED" },
        deletedAt: null,
      },
      _sum: { totalAmount: true },
    }),
    prisma.rentalContract.count({
      where: { status: { in: ["ACTIVE", "EXPIRING"] } },
    }),
    prisma.rentalContract.aggregate({
      where: { status: { in: ["ACTIVE", "EXPIRING"] } },
      _sum: { monthlyRate: true },
    }),
    prisma.office.count(),
    prisma.office.count({ where: { status: "OCCUPIED" } }),
    prisma.rentalContract.count({
      where: {
        status: { in: ["ACTIVE", "EXPIRING"] },
        endDate: { gte: todayDate, lte: addDays(todayDate, 30) },
      },
    }),
    getEventStats(),
  ]);

  const byModule: Record<string, number> = {};
  for (const g of bookingsWeekGroups) {
    byModule[g.moduleSlug] = g._count.id;
  }

  const monthlyRevenue = Number(contractsRevenueAgg._sum.monthlyRate ?? 0);
  const occupancyRate =
    totalOffices > 0
      ? Math.round((occupiedOffices / totalOffices) * 100)
      : 0;

  return {
    bookings: {
      todayTotal: bookingsTodayTotal,
      weekTotal: bookingsWeekGroups.reduce((s, g) => s + g._count.id, 0),
      byModule,
    },
    orders: {
      todayCount: ordersTodayCount,
      todayRevenue: Number(ordersTodayAgg._sum.totalAmount ?? 0),
      weekRevenue: Number(ordersWeekAgg._sum.totalAmount ?? 0),
    },
    rental: {
      activeContracts: activeContractsCount,
      monthlyRevenue,
      occupancyRate,
      expiringIn30Days: expiringContracts,
    },
    systemEvents: eventStats,
    generatedAt: now.toISOString(),
  };
}

// ─── Audit Logs ───────────────────────────────────────────────────────────────

export async function getPaginatedAuditLogs(
  filter: AuditFilter = {}
): Promise<{ logs: AuditLogEntry[]; total: number }> {
  const { userId, entity, action, dateFrom, dateTo, limit = 50, offset = 0 } = filter;

  const where = {
    ...(userId && { userId }),
    ...(entity && { entity }),
    ...(action && { action: { contains: action } }),
    ...((dateFrom || dateTo) && { createdAt: moscowDayRange(dateFrom, dateTo) }),
  };

  const [rawLogs, total] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      include: { user: { select: { name: true, email: true } } },
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: offset,
    }),
    prisma.auditLog.count({ where }),
  ]);

  const logs: AuditLogEntry[] = rawLogs.map((l) => ({
    id: l.id,
    userId: l.userId,
    userName: l.user.name,
    userEmail: l.user.email,
    action: l.action,
    entity: l.entity,
    entityId: l.entityId,
    metadata: l.metadata,
    createdAt: l.createdAt.toISOString(),
  }));

  return { logs, total };
}

// ─── Module Config ────────────────────────────────────────────────────────────

export async function updateModuleConfig(
  id: string,
  patch: ModuleConfigPatch,
  actorUserId: string
): Promise<{ id: string; slug: string; name: string; isActive: boolean; config: unknown }> {
  const existing = await prisma.module.findUnique({ where: { id } });
  if (!existing) {
    throw new ArchitectError("Модуль не найден", "MODULE_NOT_FOUND");
  }

  const updateData: Record<string, unknown> = {};
  if (patch.isActive !== undefined) updateData.isActive = patch.isActive;
  if (patch.config !== undefined) updateData.config = patch.config;

  const updated = await prisma.module.update({
    where: { id },
    data: updateData,
  });

  await logAudit(actorUserId, "module.config.update", "Module", id, {
    before: { isActive: existing.isActive, config: existing.config },
    after: patch,
  });

  if (patch.isActive === false) {
    await log.warn("architect", `Модуль ${existing.slug} отключён`, {
      moduleId: id,
      actorUserId,
    });
  }

  return {
    id: updated.id,
    slug: updated.slug,
    name: updated.name,
    isActive: updated.isActive,
    config: updated.config,
  };
}
