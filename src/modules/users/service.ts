import bcrypt from "bcryptjs";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { logAudit } from "@/lib/logger";
import { setUserAdminSections } from "@/lib/permissions";
import { normalizePhone } from "@/lib/phone";
import { bumpSessionVersion, publishAuthState } from "@/lib/session-revocation";
import { ensureManagerNotifyDefaults } from "@/modules/notifications/release-notify";
import { getDeletionBlockers, UNKNOWN_BLOCKER } from "./deletion-blockers";
import { DomainError, USER_ERROR_MESSAGES, userNotFound } from "./errors";
import { changeUserRole } from "./exclusion";
import { TEAM_ROLES, type DeletionBlocker, type ExclusionResult } from "./types";
import type { CreateUserInput, UpdateUserInput } from "./validation";

const SALT_ROUNDS = 10;

const USER_SELECT = {
  id: true,
  email: true,
  name: true,
  role: true,
  phone: true,
  image: true,
  telegramId: true,
  createdAt: true,
  notificationPreference: {
    select: { notifyReleases: true },
  },
} as const;

type SelectedUser = Prisma.UserGetPayload<{ select: typeof USER_SELECT }>;

/** PATCH response: the user + what was removed when the change excluded them. */
export type UpdatedUser = SelectedUser & { exclusion?: ExclusionResult };

/**
 * Телефон в обоих видах. phoneNormalized — ключ входа через Telegram и поиска
 * дублей: оставшись от прежнего номера, он пустил бы в аккаунт его нового
 * владельца.
 */
function phoneFields(raw: string | undefined) {
  const phone = raw?.trim() || null;
  return { phone, phoneNormalized: normalizePhone(phone) };
}

/** Занятый телефон или Telegram — понятный 409 до каких-либо изменений. */
async function assertContactsFree(
  contacts: { phone?: string | null; phoneNormalized?: string | null; telegramId?: string | null },
  exceptUserId?: string,
): Promise<void> {
  const notSelf = exceptUserId ? { id: { not: exceptUserId } } : {};
  const { phone, phoneNormalized, telegramId } = contacts;

  if (phone) {
    const owner = await prisma.user.findFirst({
      where: {
        ...notSelf,
        mergedIntoUserId: null,
        OR: [
          { phone },
          ...(phoneNormalized ? [{ phone: phoneNormalized }, { phoneNormalized }] : []),
        ],
      },
      select: { id: true },
    });
    if (owner) throw new DomainError("PHONE_IN_USE", USER_ERROR_MESSAGES.PHONE_IN_USE, 409);
  }
  if (telegramId) {
    const owner = await prisma.user.findFirst({
      where: { ...notSelf, telegramId },
      select: { id: true },
    });
    if (owner) throw new DomainError("TELEGRAM_IN_USE", USER_ERROR_MESSAGES.TELEGRAM_IN_USE, 409);
  }
}

/** Контакт заняли между проверкой и записью. */
function contactConflictOr(error: unknown): unknown {
  return (error as { code?: string }).code === "P2002"
    ? new DomainError("CONTACT_IN_USE", USER_ERROR_MESSAGES.CONTACT_IN_USE, 409)
    : error;
}

export async function createUser(input: CreateUserInput, actorId: string) {
  const normalizedEmail = input.email.toLowerCase().trim();

  const existing = await prisma.user.findUnique({
    where: { email: normalizedEmail },
  });

  if (existing) {
    throw new Error("USER_EXISTS");
  }

  const phone = phoneFields(input.phone);
  await assertContactsFree(phone);

  const passwordHash = await bcrypt.hash(input.password, SALT_ROUNDS);

  const user = await prisma.user
    .create({
      data: {
        email: normalizedEmail,
        name: input.name,
        role: input.role,
        ...phone,
        passwordHash,
      },
      select: USER_SELECT,
    })
    .catch((error: unknown) => {
      throw contactConflictOr(error);
    });

  await logAudit(actorId, "user.create", "User", user.id, { role: input.role });

  // Auto-assign "dashboard" permission for new managers so they can access admin panel
  if (input.role === "MANAGER") {
    await setUserAdminSections(user.id, ["dashboard"]);
  }

  // Subscribe new admins/managers to release notifications by default.
  if (input.role === "MANAGER" || input.role === "SUPERADMIN") {
    await ensureManagerNotifyDefaults(user.id);
  }

  return user;
}

export async function listUsers(options?: {
  search?: string;
  role?: "team";
  limit?: number;
  offset?: number;
}) {
  const { search, role, limit = 50, offset = 0 } = options ?? {};

  // Merged tombstones and the technical `system` user are not people
  // (ADR 2026-10-25-team-access-notifications §5.1).
  const conditions: Record<string, unknown>[] = [
    { mergedIntoUserId: null },
    { id: { not: "system" } },
  ];

  if (search) {
    conditions.push({
      OR: [
        { name: { contains: search, mode: "insensitive" as const } },
        { email: { contains: search, mode: "insensitive" as const } },
        { phone: { contains: search, mode: "insensitive" as const } },
        { telegramId: { contains: search, mode: "insensitive" as const } },
      ],
    });
  }

  if (role === "team") {
    conditions.push({ role: { in: ["SUPERADMIN", "ADMIN", "MANAGER"] } });
  }

  const where = { AND: conditions };

  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      select: {
        ...USER_SELECT,
        accounts: { select: { provider: true } },
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: offset,
    }),
    prisma.user.count({ where }),
  ]);

  const mapped = users.map((u) => {
    const providers: string[] = [];
    if (u.telegramId) providers.push("telegram");
    if (u.email) providers.push("credentials");
    for (const acc of u.accounts) {
      if (!providers.includes(acc.provider)) providers.push(acc.provider);
    }
    const { accounts: _accounts, ...rest } = u;
    return { ...rest, authProviders: providers };
  });

  return { users: mapped, total };
}

export async function getUser(id: string) {
  const user = await prisma.user.findUnique({
    where: { id },
    select: USER_SELECT,
  });

  if (!user) {
    throw new Error("USER_NOT_FOUND");
  }

  return user;
}

/**
 * Update a user. Role changes are delegated to `changeUserRole` (exclusion on
 * → USER, session revocation on demotion, defaults on promotion — US-A2);
 * name / phone / telegramId are plain field updates.
 */
export async function updateUser(
  id: string,
  input: UpdateUserInput,
  currentUserId: string,
): Promise<UpdatedUser> {
  const { role, confirmSeeded, ...fields } = input;

  const user = await prisma.user.findUnique({
    where: { id },
    select: { id: true, role: true, phone: true },
  });
  if (!user) throw userNotFound();

  // Форма присылает и нетронутый телефон. Пересохранять его нельзя: номер,
  // который человек вписал сам, стал бы ключом входа (см. attachPhone).
  const phone = fields.phone !== undefined ? phoneFields(fields.phone) : null;
  const data = {
    ...(fields.name !== undefined ? { name: fields.name } : {}),
    ...(phone && phone.phone !== user.phone ? phone : {}),
    ...(fields.telegramId !== undefined ? { telegramId: fields.telegramId || null } : {}),
  };
  // До смены роли: иначе отказ по контакту оставил бы запрос выполненным наполовину.
  await assertContactsFree(data, id);

  let exclusion: ExclusionResult | undefined;
  if (role !== undefined && role !== user.role) {
    const change = await changeUserRole(id, role, currentUserId, { confirmSeeded });
    if (change.kind === "excluded") exclusion = change.exclusion;
  }

  const changed = Object.keys(data).length > 0;
  const updated = changed
    ? await prisma.user
        .update({ where: { id }, data, select: USER_SELECT })
        .catch((error: unknown) => {
          throw contactConflictOr(error);
        })
    : await prisma.user.findUnique({ where: { id }, select: USER_SELECT });
  if (!updated) throw userNotFound();

  // Смену роли журналирует changeUserRole; сами значения контактов не пишем.
  if (changed) {
    await logAudit(currentUserId, "user.update", "User", id, {
      fields: Object.keys(data).filter((field) => field !== "phoneNormalized"),
    });
  }

  return exclusion ? { ...updated, exclusion } : updated;
}

/**
 * Сброс пароля суперадмином. Закрывает все открытые сессии аккаунта (см.
 * `passwordWasReset`): пароль сбрасывают в том числе потому, что доступ мог
 * оказаться у постороннего.
 */
export async function resetUserPassword(id: string, newPassword: string, actorId: string) {
  const user = await prisma.user.findUnique({ where: { id }, select: { id: true } });
  if (!user) {
    throw new Error("USER_NOT_FOUND");
  }

  const passwordHash = await bcrypt.hash(newPassword, SALT_ROUNDS);

  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id }, data: { passwordHash } });
    await bumpSessionVersion(tx, id);
    await tx.auditLog.create({
      data: { userId: actorId, action: "user.password_reset", entity: "User", entityId: id },
    });
  });
  await publishAuthState(id);
}

/**
 * Hard-delete an account without history (AC-A3.5). Anything that references
 * the user through a RESTRICT relation is reported as `USER_HAS_HISTORY` with
 * the per-type counts (AC-A3.1) instead of a database error.
 */
export async function deleteUser(id: string, currentUserId: string): Promise<void> {
  if (id === currentUserId) {
    throw new DomainError("CANNOT_DELETE_SELF", USER_ERROR_MESSAGES.CANNOT_DELETE_SELF, 400);
  }

  const user = await prisma.user.findUnique({
    where: { id },
    select: { id: true, role: true, mergedIntoUserId: true },
  });
  if (!user) throw userNotFound();

  const isTeamMember = TEAM_ROLES.has(user.role) && user.mergedIntoUserId === null;

  const blockers = await getDeletionBlockers(id);
  if (blockers.length > 0) throw userHasHistory(blockers, isTeamMember);

  try {
    await prisma.$transaction([
      prisma.user.delete({ where: { id } }),
      prisma.auditLog.create({
        data: {
          userId: currentUserId,
          action: "user.delete",
          entity: "User",
          entityId: id,
          metadata: { role: user.role },
        },
      }),
    ]);
  } catch (error) {
    // Race: a RESTRICT row appeared between the check and the delete, or a
    // relation the registry does not know yet. Never a 500 on an FK violation.
    if (
      typeof error === "object" &&
      error !== null &&
      (error as { code?: string }).code === "P2003"
    ) {
      const recomputed = await getDeletionBlockers(id);
      throw userHasHistory(recomputed.length > 0 ? recomputed : [UNKNOWN_BLOCKER], isTeamMember);
    }
    throw error;
  }

  // The account is gone: drop the cached auth state so its sessions end now.
  await publishAuthState(id);
}

function userHasHistory(blockers: DeletionBlocker[], isTeamMember: boolean): DomainError {
  return new DomainError(
    "USER_HAS_HISTORY",
    isTeamMember
      ? USER_ERROR_MESSAGES.USER_HAS_HISTORY_TEAM
      : USER_ERROR_MESSAGES.USER_HAS_HISTORY_CLIENT,
    409,
    { blockers, isTeamMember },
  );
}
