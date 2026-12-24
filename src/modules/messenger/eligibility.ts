import { prisma } from "@/lib/db";
import type { EligibilityResult } from "./types";

const ACTIVE_CONTRACT = { status: { in: ["ACTIVE" as const, "EXPIRING" as const] } };

function tenantEmails(tenant: { email: string | null; emailsExtra: unknown }): string[] {
  const extra = Array.isArray(tenant.emailsExtra)
    ? tenant.emailsExtra.filter((e): e is string => typeof e === "string")
    : [];
  return [tenant.email, ...extra].filter((e): e is string => !!e).map((e) => e.trim().toLowerCase());
}

/**
 * Соседи по офису: арендатор не связан с User в схеме, поэтому сопоставляем по
 * подтверждённому email из карточки арендатора. Телефон не годится — его
 * человек вписывает в профиль без проверки.
 */
async function listCoTenantUserIds(userId: string): Promise<string[]> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, emailVerified: true },
  });
  if (!user?.email || !user.emailVerified) return [];
  const email = user.email.trim().toLowerCase();

  const myContracts = await prisma.rentalContract.findMany({
    where: {
      ...ACTIVE_CONTRACT,
      tenant: {
        isDeleted: false,
        OR: [
          { email: { equals: email, mode: "insensitive" } },
          { emailsExtra: { array_contains: [email] } },
        ],
      },
    },
    select: { officeId: true, tenantId: true },
  });
  if (myContracts.length === 0) return [];

  const neighbours = await prisma.tenant.findMany({
    where: {
      isDeleted: false,
      OR: [
        { id: { in: myContracts.map((c) => c.tenantId) } },
        {
          contracts: {
            some: { ...ACTIVE_CONTRACT, officeId: { in: myContracts.map((c) => c.officeId) } },
          },
        },
      ],
    },
    select: { email: true, emailsExtra: true },
  });

  const emails = [...new Set(neighbours.flatMap(tenantEmails))];
  if (emails.length === 0) return [];
  const users = await prisma.user.findMany({
    where: {
      mergedIntoUserId: null,
      emailVerified: { not: null },
      OR: emails.map((e) => ({ email: { equals: e, mode: "insensitive" as const } })),
    },
    select: { id: true },
  });
  return users.map((u) => u.id);
}

/** Участники групп, которые создала администрация парка. */
async function listGroupMateIds(userId: string): Promise<string[]> {
  const mates = await prisma.chatParticipant.findMany({
    where: {
      leftAt: null,
      chat: { kind: "GROUP", participants: { some: { userId, leftAt: null } } },
    },
    select: { userId: true },
    distinct: ["userId"],
  });
  return mates.map((m) => m.userId);
}

/** Кому пользователь вправе написать лично — и кого вправе найти по имени. */
export async function listConnectedUserIds(userId: string): Promise<string[]> {
  const [groupMates, coTenants] = await Promise.all([
    listGroupMateIds(userId),
    listCoTenantUserIds(userId),
  ]);
  return [...new Set([...groupMates, ...coTenants])].filter((id) => id !== userId);
}

/**
 * Determines if userA can start a DIRECT chat with userB.
 *
 * Allowed when at least one of:
 * 1. An admin already created a GROUP chat that includes both users.
 * 2. Both are tenants of the same office / company with an active contract.
 *
 * Общая бронь беседки или приставки связью НЕ считается: по ней любой гость
 * увидел бы имена остальных гостей и мог им писать.
 */
export async function canStartDirect(
  userIdA: string,
  userIdB: string,
): Promise<EligibilityResult> {
  if (userIdA === userIdB) {
    return { ok: false, reason: "no_shared_connection" };
  }

  if ((await listGroupMateIds(userIdA)).includes(userIdB)) {
    return { ok: true, reason: "admin_created" };
  }
  if ((await listCoTenantUserIds(userIdA)).includes(userIdB)) {
    return { ok: true, reason: "shared_office" };
  }
  return { ok: false, reason: "no_shared_connection" };
}
