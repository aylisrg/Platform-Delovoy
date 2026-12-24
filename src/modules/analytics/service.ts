import { redis, redisAvailable } from "@/lib/redis";
import { toISODate, parseMoscowDateTime } from "@/lib/format";
import { prisma } from "@/lib/db";
import { Prisma } from "@prisma/client";
import { MetrikaClient, type RawGoalConversion, type AdSourceMetrics } from "./metrika-client";
import { DirectClient } from "./direct-client";
import type {
  DateRange,
  OverviewData,
  CampaignsData,
  ConversionsData,
  AdvertisingSummary,
  CampaignStats,
  GoalConversion,
  AccountBalance,
} from "./types";

const CACHE_TTL = 900; // 15 minutes
const BALANCE_CACHE_TTL = 300; // 5 minutes

/** Сводка только по выданным разделам. Сбой БД не превращается в нулевые показатели. */
export async function getDashboardStats(sections: string[], now = new Date()) {
  const allowed = new Set(sections);
  const today = toISODate(now);
  // Booking.date — календарная дата (полночь UTC), Order.createdAt — момент времени.
  const bookingStart = new Date(today);
  const bookingEnd = new Date(bookingStart);
  bookingEnd.setUTCDate(bookingEnd.getUTCDate() + 1);
  const orderStart = parseMoscowDateTime(today, "00:00");
  const orderEnd = parseMoscowDateTime(bookingEnd.toISOString().slice(0, 10), "00:00");
  const countBookings = (moduleSlug: string) => allowed.has(moduleSlug)
    ? prisma.booking.count({ where: { moduleSlug, date: { gte: bookingStart, lt: bookingEnd }, status: { not: "CANCELLED" }, deletedAt: null } })
    : Promise.resolve(null);

  try {
    const [activeModules, totalModules, gazeboBookingsToday, psParkBookingsToday, ordersToday] = await Promise.all([
      allowed.has("modules") ? prisma.module.count({ where: { isActive: true } }) : null,
      allowed.has("modules") ? prisma.module.count() : null,
      countBookings("gazebos"),
      countBookings("ps-park"),
      allowed.has("cafe") ? prisma.order.count({ where: { createdAt: { gte: orderStart, lt: orderEnd }, status: { not: "CANCELLED" }, deletedAt: null } }) : null,
    ]);
    return { activeModules, totalModules, gazeboBookingsToday, psParkBookingsToday, ordersToday,
      bookingsToday: (gazeboBookingsToday ?? 0) + (psParkBookingsToday ?? 0) };
  } catch {
    return null;
  }
}

// Отчёт CAMPAIGN_PERFORMANCE_REPORT в direct-client.ts всегда запрашивается
// с IncludeVAT: "YES" — это влияет на сверку с кабинетом Директа, где могут
// быть включены оба представления.
const COST_INCLUDES_VAT = true;

function getMetrikaClient(): MetrikaClient {
  const token = process.env.YANDEX_OAUTH_TOKEN;
  const counterId = process.env.YANDEX_METRIKA_COUNTER_ID || "73068007";
  if (!token) throw new Error("YANDEX_TOKEN_MISSING: YANDEX_OAUTH_TOKEN not set");
  return new MetrikaClient(token, counterId);
}

function getDirectClient(): DirectClient {
  const token = process.env.YANDEX_OAUTH_TOKEN;
  const login = process.env.YANDEX_DIRECT_CLIENT_LOGIN;
  if (!token) throw new Error("YANDEX_TOKEN_MISSING: YANDEX_OAUTH_TOKEN not set");
  if (!login) throw new Error("YANDEX_TOKEN_MISSING: YANDEX_DIRECT_CLIENT_LOGIN not set");
  return new DirectClient(token, login);
}

/**
 * Сегодняшняя дата в часовом поясе Москвы — синхронизирует наши периоды
 * с тем, что показывает кабинет Яндекс.Директа.
 */
function moscowToday(): string {
  return toISODate(new Date());
}

function moscowDateMinusDays(days: number): string {
  const now = new Date();
  // Возьмём ISO-полдень "сегодня" в Москве, отнимем нужное число суток.
  const todayMoscow = toISODate(now); // "YYYY-MM-DD"
  const [y, m, d] = todayMoscow.split("-").map(Number);
  // Полдень UTC безопасен от DST-проблем при сдвиге на сутки.
  const base = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  base.setUTCDate(base.getUTCDate() - days);
  return toISODate(base);
}

export function resolveDateRange(params: {
  dateFrom?: string;
  dateTo?: string;
  period?: "today" | "7d" | "30d";
}): DateRange {
  if (params.dateFrom && params.dateTo) {
    return { dateFrom: params.dateFrom, dateTo: params.dateTo };
  }

  const period = params.period ?? "7d";
  const today = moscowToday();

  switch (period) {
    case "today":
      return { dateFrom: today, dateTo: today };
    case "30d":
      return { dateFrom: moscowDateMinusDays(29), dateTo: today };
    case "7d":
    default:
      return { dateFrom: moscowDateMinusDays(6), dateTo: today };
  }
}

function enrichCampaigns(raw: CampaignStats[]): {
  campaigns: CampaignStats[];
  totals: AdvertisingSummary;
} {
  const totalCost = raw.reduce((sum, c) => sum + c.cost, 0);
  const totalImpressions = raw.reduce((sum, c) => sum + c.impressions, 0);
  const totalClicks = raw.reduce((sum, c) => sum + c.clicks, 0);

  const campaigns = raw.map((c) => ({
    ...c,
    costShare:
      totalCost > 0 ? Math.round((c.cost / totalCost) * 10000) / 100 : 0,
  }));

  const totals: AdvertisingSummary = {
    impressions: totalImpressions,
    clicks: totalClicks,
    ctr:
      totalImpressions > 0
        ? Math.round((totalClicks / totalImpressions) * 10000) / 100
        : 0,
    cost: Math.round(totalCost * 100) / 100,
    avgCpc:
      totalClicks > 0 ? Math.round((totalCost / totalClicks) * 100) / 100 : 0,
  };

  return { campaigns, totals };
}

function enrichGoals(
  rawGoals: RawGoalConversion[],
  adMetrics: AdSourceMetrics | null,
  totalCost: number | null
): GoalConversion[] {
  const totalReaches = rawGoals.reduce((sum, g) => sum + g.reaches, 0);
  const totalAdReaches = adMetrics
    ? rawGoals.reduce((sum, g) => sum + (adMetrics.goalReaches.get(g.goalId) ?? 0), 0)
    : 0;

  return rawGoals.map((g) => {
    const reachesFromAds = adMetrics ? (adMetrics.goalReaches.get(g.goalId) ?? 0) : null;
    const share =
      totalReaches > 0
        ? Math.round((g.reaches / totalReaches) * 10000) / 100
        : 0;

    // Распределённый расход — по доле РЕКЛАМНЫХ достижений, а не общих.
    // Если у цели нет ad-достижений, расход на неё не приписываем.
    const attributedCost =
      reachesFromAds !== null && totalAdReaches > 0 && totalCost
        ? Math.round(((reachesFromAds / totalAdReaches) * totalCost) * 100) / 100
        : null;

    const costPerAdConversion =
      reachesFromAds && totalCost
        ? Math.round((totalCost / totalAdReaches) * 100) / 100
        : null;

    return {
      goalId: g.goalId,
      goalName: g.goalName,
      goalType: g.goalType,
      reaches: g.reaches,
      reachesFromAds,
      conversionRate: g.conversionRate,
      shareOfConversions: share,
      attributedCost,
      costPerAdConversion,
    };
  });
}

async function fetchBalance(forceRefresh: boolean): Promise<AccountBalance> {
  const cacheKey = `analytics:balance:${process.env.YANDEX_DIRECT_CLIENT_LOGIN ?? "unknown"}`;

  return withCache(
    cacheKey,
    async () => {
      try {
        const direct = getDirectClient();
        return await direct.getAccountBalance(process.env.YANDEX_DIRECT_BALANCE_MANUAL);
      } catch {
        const manual = process.env.YANDEX_DIRECT_BALANCE_MANUAL;
        if (manual) {
          const parsed = parseFloat(manual.replace(/\s+/g, "").replace(",", "."));
          if (Number.isFinite(parsed)) {
            return {
              amount: parsed,
              currency: "RUB",
              source: "manual_env" as const,
              message: "Значение из YANDEX_DIRECT_BALANCE_MANUAL",
            };
          }
        }
        return {
          amount: null,
          currency: "RUB",
          source: "unavailable" as const,
          message: "Не настроены YANDEX_OAUTH_TOKEN / YANDEX_DIRECT_CLIENT_LOGIN",
        };
      }
    },
    { forceRefresh, ttl: BALANCE_CACHE_TTL }
  ).then((cached) => {
    const { cachedAt, ...rest } = cached;
    void cachedAt;
    return rest;
  });
}

const campaignStatsInFlight = new Map<string, Promise<CampaignStats[]>>();

/**
 * Страница одновременно открывает сводку, кампании и конверсии, и каждой нужен
 * один и тот же отчёт Директа: одновременные запросы делят один вызов.
 */
function loadCampaignStats({ dateFrom, dateTo }: DateRange): Promise<CampaignStats[]> {
  const key = `${dateFrom}:${dateTo}`;
  let request = campaignStatsInFlight.get(key);
  if (!request) {
    request = (async () => getDirectClient().getCampaignStats(dateFrom, dateTo))().finally(() =>
      campaignStatsInFlight.delete(key)
    );
    campaignStatsInFlight.set(key, request);
  }
  return request;
}

/**
 * Источники, без которых отчёт ещё полезен. Сбой превращается в null («нет
 * данных», а не ноль), и такой неполный отчёт нельзя класть в кэш.
 */
function optionalSources() {
  let complete = true;
  return {
    optional: <T>(source: Promise<T>): Promise<T | null> =>
      source.catch(() => {
        complete = false;
        return null;
      }),
    isComplete: () => complete,
  };
}

function sumReaches(adMetrics: AdSourceMetrics): number {
  return Array.from(adMetrics.goalReaches.values()).reduce((s, n) => s + n, 0);
}

async function getPrimaryGoalId(): Promise<number | null> {
  try {
    const mod = await prisma.module.findUnique({
      where: { slug: "analytics" },
      select: { config: true },
    });
    const config = mod?.config as Record<string, unknown> | null;
    const id = config?.primaryGoalId;
    return typeof id === "number" ? id : null;
  } catch {
    return null;
  }
}

export async function setPrimaryGoalId(goalId: number | null): Promise<void> {
  const existing = await prisma.module.findUnique({
    where: { slug: "analytics" },
    select: { config: true },
  });
  const base = (existing?.config as Record<string, unknown>) ?? {};
  const newConfig: Record<string, unknown> = { ...base };
  if (goalId === null) {
    delete newConfig.primaryGoalId;
  } else {
    newConfig.primaryGoalId = goalId;
  }
  const configJson = newConfig as Prisma.InputJsonValue;

  await prisma.module.upsert({
    where: { slug: "analytics" },
    update: { config: configJson },
    create: { slug: "analytics", name: "Analytics", isActive: true, config: configJson },
  });
}

export async function getOverview(
  dateRange: DateRange,
  forceRefresh: boolean
): Promise<OverviewData> {
  const cacheKey = `analytics:overview:v4:${dateRange.dateFrom}:${dateRange.dateTo}`;
  const { optional, isComplete } = optionalSources();

  return withCache(
    cacheKey,
    async () => {
      const metrika = getMetrikaClient();

      const [traffic, trafficSources, rawGoals, adMetrics, rawCampaigns, balance, primaryGoalId] =
        await Promise.all([
          metrika.getTrafficSummary(dateRange.dateFrom, dateRange.dateTo),
          optional(metrika.getTrafficSources(dateRange.dateFrom, dateRange.dateTo)),
          metrika.getGoalConversions(dateRange.dateFrom, dateRange.dateTo),
          optional(metrika.getAdSourceMetrics(dateRange.dateFrom, dateRange.dateTo)),
          optional(loadCampaignStats(dateRange)),
          fetchBalance(forceRefresh),
          getPrimaryGoalId(),
        ]);

      const { campaigns, totals } = enrichCampaigns(rawCampaigns ?? []);
      const advertising = rawCampaigns ? totals : null;
      const goals = enrichGoals(rawGoals, adMetrics, advertising?.cost ?? null);
      const totalConversions = goals.reduce((sum, g) => sum + g.reaches, 0);
      const primaryGoalConversions = primaryGoalId != null
        ? (goals.find((g) => g.goalId === primaryGoalId)?.reaches ?? null)
        : null;
      const adSourceConversions = adMetrics ? sumReaches(adMetrics) : null;

      const activeCampaigns = campaigns.filter(
        (c) => c.status === "ACCEPTED" && c.impressions > 0
      ).length;

      const withTraffic = campaigns.filter((c) => c.impressions > 0);
      const sortedByCtr = [...withTraffic].sort((a, b) => b.ctr - a.ctr);
      const best = sortedByCtr[0];
      const worst = sortedByCtr[sortedByCtr.length - 1];

      return {
        period: dateRange,
        traffic,
        adSourceVisits: adMetrics?.visits ?? null,
        trafficSources: trafficSources ?? [],
        advertising,
        balance,
        conversions: goals,
        campaigns,
        summary: {
          totalConversions,
          adSourceConversions,
          totalCost: advertising?.cost ?? null,
          costPerAdConversion:
            adSourceConversions && advertising?.cost
              ? Math.round((advertising.cost / adSourceConversions) * 100) / 100
              : null,
          activeCampaigns,
          bestCampaignByCtr: best
            ? { name: best.campaignName, ctr: best.ctr }
            : null,
          worstCampaignByCtr:
            worst && worst !== best
              ? { name: worst.campaignName, ctr: worst.ctr }
              : null,
          costIncludesVat: COST_INCLUDES_VAT,
          primaryGoalId,
          primaryGoalConversions,
        },
      };
    },
    { forceRefresh, ttl: CACHE_TTL, shouldCache: isComplete }
  );
}

export async function getCampaigns(
  dateRange: DateRange,
  forceRefresh: boolean
): Promise<CampaignsData> {
  const cacheKey = `analytics:campaigns:v2:${dateRange.dateFrom}:${dateRange.dateTo}`;

  return withCache(
    cacheKey,
    async () => {
      const raw = await loadCampaignStats(dateRange);
      const { campaigns, totals } = enrichCampaigns(raw);
      const sorted = [...campaigns].sort((a, b) => b.cost - a.cost);
      return { period: dateRange, campaigns: sorted, totals };
    },
    { forceRefresh, ttl: CACHE_TTL }
  );
}

export async function getConversions(
  dateRange: DateRange,
  forceRefresh: boolean
): Promise<ConversionsData> {
  const cacheKey = `analytics:conversions:v4:${dateRange.dateFrom}:${dateRange.dateTo}`;
  const { optional, isComplete } = optionalSources();

  return withCache(
    cacheKey,
    async () => {
      const metrika = getMetrikaClient();

      const [rawGoals, rawCampaigns, traffic, adMetrics] = await Promise.all([
        metrika.getGoalConversions(dateRange.dateFrom, dateRange.dateTo),
        optional(loadCampaignStats(dateRange)),
        metrika.getTrafficSummary(dateRange.dateFrom, dateRange.dateTo),
        optional(metrika.getAdSourceMetrics(dateRange.dateFrom, dateRange.dateTo)),
      ]);

      const totalCost = rawCampaigns?.reduce((sum, c) => sum + c.cost, 0) ?? null;
      const adClicks = rawCampaigns?.reduce((sum, c) => sum + c.clicks, 0) ?? null;
      const goals = enrichGoals(rawGoals, adMetrics, totalCost);
      const totalReaches = goals.reduce((sum, g) => sum + g.reaches, 0);
      const adVisits = adMetrics?.visits ?? null;
      const adConversions = adMetrics ? sumReaches(adMetrics) : null;

      return {
        period: dateRange,
        goals,
        funnel: {
          adClicks,
          adVisits,
          adConversions,
          adConversionRate:
            adVisits === null || adConversions === null
              ? null
              : adVisits > 0
                ? Math.round((adConversions / adVisits) * 10000) / 100
                : 0,
          totalVisits: traffic.visits,
          totalGoalReaches: totalReaches,
        },
      };
    },
    { forceRefresh, ttl: CACHE_TTL, shouldCache: isComplete }
  );
}

export async function getBalance(forceRefresh: boolean): Promise<AccountBalance> {
  return fetchBalance(forceRefresh);
}

// --- Cache helper ---

async function withCache<T>(
  cacheKey: string,
  fetcher: () => Promise<T>,
  options: { forceRefresh: boolean; ttl: number; shouldCache?: () => boolean }
): Promise<T & { cachedAt: string }> {
  if (redisAvailable && !options.forceRefresh) {
    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        return JSON.parse(cached) as T & { cachedAt: string };
      }
    } catch {
      // Redis error, proceed without cache
    }
  }

  if (redisAvailable && options.forceRefresh) {
    try {
      await redis.del(cacheKey);
    } catch {
      // ignore
    }
  }

  const data = await fetcher();
  const result = { ...data, cachedAt: new Date().toISOString() };

  if (redisAvailable && (options.shouldCache?.() ?? true)) {
    try {
      await redis.setex(cacheKey, options.ttl, JSON.stringify(result));
    } catch {
      // Cache write failed, data still returned
    }
  }

  return result;
}

/** Operational queues. Never query sections absent from the actor's grants. */
export async function getWorkday(sections: string[], userId: string, role: string, now = new Date()) {
  const allowed = new Set(sections);
  const modules = ["gazebos", "ps-park"].filter((slug) => allowed.has(slug));
  const today = toISODate(now);
  const start = parseMoscowDateTime(today, "00:00");
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  const bookingsWhere: Prisma.BookingWhereInput = { moduleSlug: { in: modules }, deletedAt: null };
  const result = await Promise.allSettled([
    modules.length ? prisma.booking.findMany({ where: { ...bookingsWhere, status: "PENDING", endTime: { gt: now } }, select: { id: true, moduleSlug: true, clientName: true, startTime: true, endTime: true, status: true }, orderBy: { startTime: "asc" }, take: 8 }) : Promise.resolve(null),
    modules.length ? prisma.booking.findMany({ where: { ...bookingsWhere, status: "CONFIRMED", startTime: { gte: start, lt: end }, endTime: { gt: now } }, select: { id: true, moduleSlug: true, clientName: true, startTime: true, endTime: true, status: true }, orderBy: { startTime: "asc" }, take: 8 }) : Promise.resolve(null),
    modules.length ? prisma.booking.findMany({ where: { ...bookingsWhere, status: "CHECKED_IN" }, select: { id: true, moduleSlug: true, clientName: true, startTime: true, endTime: true, status: true }, orderBy: { endTime: "asc" }, take: 8 }) : Promise.resolve(null),
    allowed.has("cafe") ? prisma.order.findMany({ where: { moduleSlug: "cafe", status: { in: ["NEW", "PREPARING", "READY"] }, deletedAt: null }, select: { id: true, status: true, createdAt: true, deliveryTo: true }, orderBy: { createdAt: "asc" }, take: 8 }) : Promise.resolve(null),
    allowed.has("tasks") ? prisma.task.findMany({ where: { deletedAt: null, closedAt: null, ...(!["ADMIN", "SUPERADMIN"].includes(role) ? { OR: [{ reporterUserId: userId }, { assignees: { some: { userId } } }] } : {}) }, select: { publicId: true, title: true, dueAt: true }, orderBy: [{ dueAt: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }], take: 8 }) : Promise.resolve(null),
  ]);
  const [pending, upcoming, sessions, orders, tasks] = result;
  return { today, pending: pending.status === "fulfilled" ? pending.value : undefined, upcoming: upcoming.status === "fulfilled" ? upcoming.value : undefined, sessions: sessions.status === "fulfilled" ? sessions.value : undefined, orders: orders.status === "fulfilled" ? orders.value : undefined, tasks: tasks.status === "fulfilled" ? tasks.value : undefined };
}
