import crypto from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { redis } from "@/lib/redis";
import { normalizePhone as normalizeMobile } from "@/lib/phone";
import { sendTransactionalEmail } from "@/modules/notifications/channels/email";
import { recordDashboardEvent } from "@/modules/analytics/dashboard-events";
import type {
  ProfileData,
  UpdateNameInput,
  AttachEmailRequestInput,
  AttachEmailConfirmInput,
  AttachPhoneRequestInput,
  AttachEmailRequestResult,
  AttachEmailConfirmResult,
  AttachPhoneConfirmResult,
  DetachableChannel,
} from "./types";

// Redis key prefix — separate from auth flows
const PROFILE_EMAIL_VERIFY_PREFIX = "profile:email-verify:";

const EMAIL_TOKEN_TTL = 600; // 10 minutes

function normalizePhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return digits.startsWith("8") && digits.length === 11
    ? "7" + digits.slice(1)
    : digits;
}

function generateToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

// ── GET PROFILE ──────────────────────────────────────────────────────────────

export async function getProfile(userId: string): Promise<ProfileData> {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      image: true,
      email: true,
      phone: true,
      telegramId: true,
      accounts: {
        where: { provider: "yandex" },
        select: { providerAccountId: true },
        take: 1,
      },
    },
  });

  return {
    id: user.id,
    name: user.name,
    image: user.image,
    contacts: {
      telegram: user.telegramId,
      yandex:
        user.accounts.length > 0
          ? {
              email: user.email ?? user.accounts[0].providerAccountId,
              name: user.name,
            }
          : null,
      email: user.email,
      phone: user.phone,
    },
  };
}

// ── DETACH CHANNEL ──────────────────────────────────────────────────────────

export async function detachChannel(
  userId: string,
  channel: DetachableChannel,
): Promise<{ detached: string }> {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      telegramId: true,
      email: true,
      phone: true,
      passwordHash: true,
      vkId: true,
      accounts: {
        select: { provider: true },
      },
    },
  });

  // Phone and retired OAuth accounts cannot be used to sign in. A password
  // requires the email being detached, so it is not an independent fallback.
  const canStillSignIn =
    (channel !== "telegram" && !!user.telegramId) ||
    (channel !== "email" && !!user.email) ||
    !!user.vkId ||
    user.accounts.some((account) => account.provider === "vk-id");
  if (!canStillSignIn) {
    throw Object.assign(
      new Error(
        "Это единственный способ входа. Привяжите другой канал перед отвязкой.",
      ),
      { code: "LAST_AUTH_METHOD" },
    );
  }

  // Verify channel is attached
  switch (channel) {
    case "telegram":
      if (!user.telegramId) {
        throw Object.assign(
          new Error("Этот канал не привязан к вашему аккаунту"),
          { code: "NOT_ATTACHED" },
        );
      }
      await prisma.user.update({
        where: { id: userId },
        data: { telegramId: null },
      });
      break;

    case "email":
      if (!user.email) {
        throw Object.assign(
          new Error("Этот канал не привязан к вашему аккаунту"),
          { code: "NOT_ATTACHED" },
        );
      }
      await prisma.user.update({
        where: { id: userId },
        // emailNormalized тоже: по нему бот привязывает Telegram, и новый
        // владелец адреса попал бы в этот кабинет.
        data: { email: null, emailNormalized: null, emailVerified: null },
      });
      break;

    case "phone":
      if (!user.phone) {
        throw Object.assign(
          new Error("Этот канал не привязан к вашему аккаунту"),
          { code: "NOT_ATTACHED" },
        );
      }
      await prisma.user.update({
        where: { id: userId },
        // Оба поля: по phoneNormalized входят через Telegram и сливают
        // аккаунты, и новый владелец номера попал бы в этот кабинет.
        data: { phone: null, phoneNormalized: null },
      });
      break;

    case "yandex": {
      const yandexAccount = user.accounts.find((a) => a.provider === "yandex");
      if (!yandexAccount) {
        throw Object.assign(
          new Error("Этот канал не привязан к вашему аккаунту"),
          { code: "NOT_ATTACHED" },
        );
      }
      await prisma.account.deleteMany({
        where: { userId, provider: "yandex" },
      });
      break;
    }
  }

  // Audit log
  await prisma.auditLog.create({
    data: {
      userId,
      action: "profile.detach",
      entity: "User",
      entityId: userId,
      metadata: { channel },
    },
  });

  return { detached: channel };
}

// ── UPDATE NAME ───────────────────────────────────────────────────────────────

export async function updateName(
  userId: string,
  input: UpdateNameInput,
): Promise<{ name: string }> {
  const updated = await prisma.user.update({
    where: { id: userId },
    data: { name: input.name },
    select: { name: true },
  });

  await prisma.auditLog.create({
    data: {
      userId,
      action: "profile.name_update",
      entity: "User",
      entityId: userId,
    },
  });

  return { name: updated.name! };
}

// ── ATTACH EMAIL ─────────────────────────────────────────────────────────────

export async function requestEmailAttach(
  userId: string,
  input: AttachEmailRequestInput,
): Promise<AttachEmailRequestResult> {
  const normalized = input.email.toLowerCase().trim();

  // Check if already attached to this account
  const currentUser = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true },
  });

  if (currentUser?.email === normalized) {
    throw Object.assign(new Error("Email уже привязан к вашему аккаунту"), {
      code: "EMAIL_ALREADY_ATTACHED",
    });
  }

  // Check if used by another account
  const existingOwner = await prisma.user.findUnique({
    where: { email: normalized },
    select: { id: true },
  });

  if (existingOwner && existingOwner.id !== userId) {
    throw Object.assign(new Error("Email уже привязан к другому аккаунту"), {
      code: "EMAIL_IN_USE",
    });
  }

  // Generate and store verification token
  const token = generateToken();
  const key = PROFILE_EMAIL_VERIFY_PREFIX + userId;

  // Store: token → email (so we know which email to attach on confirm)
  await redis.set(key, `${token}:${normalized}`, "EX", EMAIL_TOKEN_TTL);

  // Send verification email
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
  const verifyUrl = `${appUrl}/dashboard?attachEmail=${token}`;

  const result = await sendTransactionalEmail({
    to: normalized,
    subject: "Деловой Парк — подтвердите email",
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 24px; background: #fff;">
        <h2 style="color: #1d1d1f; font-size: 22px; margin-bottom: 8px;">Подтвердите email</h2>
        <p style="color: #6e6e73; font-size: 15px; margin-bottom: 24px;">
          Нажмите кнопку ниже, чтобы привязать этот адрес к вашему аккаунту в Деловой Парк. Ссылка действительна 10 минут.
        </p>
        <a href="${verifyUrl}"
           style="display: inline-block; background: #0071e3; color: #fff; text-decoration: none;
                  padding: 14px 28px; border-radius: 980px; font-size: 15px; font-weight: 500;">
          Подтвердить email
        </a>
        <p style="color: #aeaeb2; font-size: 13px; margin-top: 24px;">
          Если вы не запрашивали это письмо — просто проигнорируйте его.
        </p>
        <hr style="border: none; border-top: 1px solid #e5e5e5; margin: 24px 0;" />
        <p style="color: #aeaeb2; font-size: 12px; word-break: break-all;">
          Если кнопка не работает, перейдите по ссылке:<br>${verifyUrl}
        </p>
      </div>
    `,
    text: `Деловой Парк — подтвердите email\n\nПерейдите по ссылке для привязки email (действительна 10 минут):\n${verifyUrl}\n\nЕсли вы не запрашивали это — проигнорируйте письмо.`,
  });

  if (!result.success) {
    throw Object.assign(new Error("Не удалось отправить письмо"), {
      code: "SEND_FAILED",
    });
  }

  return { sent: true };
}

export async function confirmEmailAttach(
  userId: string,
  input: AttachEmailConfirmInput,
): Promise<AttachEmailConfirmResult> {
  const key = PROFILE_EMAIL_VERIFY_PREFIX + userId;
  const stored = await redis.get(key);

  if (!stored) {
    throw Object.assign(new Error("Неверный или истёкший токен"), {
      code: "INVALID_TOKEN",
    });
  }

  const [storedToken, storedEmail] = stored.split(":");

  if (storedToken !== input.token.trim()) {
    throw Object.assign(new Error("Неверный токен"), {
      code: "INVALID_TOKEN",
    });
  }

  // Token is valid — check uniqueness again (race condition protection)
  const existingOwner = await prisma.user.findUnique({
    where: { email: storedEmail },
    select: { id: true },
  });

  if (existingOwner && existingOwner.id !== userId) {
    await redis.del(key);
    throw Object.assign(new Error("Email уже привязан к другому аккаунту"), {
      code: "EMAIL_IN_USE",
    });
  }

  // Attach email. Владение адресом только что доказано ссылкой из письма, так
  // что ключ, оставшийся от прежней отвязки в чужом аккаунте, снимаем.
  await prisma
    .$transaction([
      prisma.user.updateMany({
        where: {
          id: { not: userId },
          emailNormalized: storedEmail,
          OR: [{ email: null }, { NOT: { email: { equals: storedEmail, mode: "insensitive" } } }],
        },
        data: { emailNormalized: null },
      }),
      prisma.user.update({
        where: { id: userId },
        data: { email: storedEmail, emailNormalized: storedEmail, emailVerified: new Date() },
      }),
    ])
    .catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw Object.assign(new Error("Email уже привязан к другому аккаунту"), {
          code: "EMAIL_IN_USE",
        });
      }
      throw error;
    });

  // Clean up
  await redis.del(key);

  await prisma.auditLog.create({
    data: {
      userId,
      action: "profile.email_attach",
      entity: "User",
      entityId: userId,
    },
  });
  await recordDashboardEvent(userId, "contact_link_succeeded", {
    channel: "email",
  });

  return { email: storedEmail };
}

// ── ATTACH PHONE ─────────────────────────────────────────────────────────────

export async function attachPhone(
  userId: string,
  input: AttachPhoneRequestInput,
): Promise<AttachPhoneConfirmResult> {
  const normalized = normalizePhone(input.phone);
  if (normalized.length < 10 || normalized.length > 15) {
    throw Object.assign(new Error("Некорректный номер телефона"), {
      code: "VALIDATION_ERROR",
    });
  }

  const phoneFormatted = "+" + normalized;

  const currentUser = await prisma.user.findUnique({
    where: { id: userId },
    select: { phone: true, phoneNormalized: true },
  });

  if (currentUser?.phone === phoneFormatted) {
    throw Object.assign(new Error("Номер уже привязан к вашему аккаунту"), {
      code: "PHONE_ALREADY_ATTACHED",
    });
  }

  const mobile = normalizeMobile(phoneFormatted);
  const phoneInUse = () =>
    Object.assign(new Error("Номер уже привязан к другому аккаунту. Если он ваш, напишите администратору — он объединит данные"), {
      code: "PHONE_IN_USE",
    });

  // Номер в свободном виде находит только phoneNormalized. Карточка, которую
  // менеджер завёл при брони по телефону, — ещё не аккаунт: войти в неё нельзя,
  // и отказ из-за неё не дал бы гостю вписать собственный номер.
  const existingOwner = await prisma.user.findFirst({
    where: {
      id: { not: userId },
      mergedIntoUserId: null,
      OR: [
        { phone: phoneFormatted },
        ...(mobile
          ? [{
              phoneNormalized: mobile,
              OR: [
                { email: { not: null } },
                { telegramId: { not: null } },
                { vkId: { not: null } },
                { passwordHash: { not: null } },
              ],
            }]
          : []),
      ],
    },
    select: { id: true },
  });
  if (existingOwner) throw phoneInUse();

  // Владение номером здесь никто не проверял, а phoneNormalized — ключ, по
  // которому вход через Telegram и слияние признают хозяина. Поэтому его не
  // заполняем, а отпечаток прежнего номера снимаем.
  const verified = mobile !== null && currentUser?.phoneNormalized === mobile;
  try {
    await prisma.user.update({
      where: { id: userId },
      data: {
        phone: phoneFormatted,
        ...(verified ? {} : { phoneNormalized: null }),
      },
    });
  } catch (err) {
    // Номер заняли между проверкой и записью.
    if ((err as { code?: string }).code === "P2002") throw phoneInUse();
    throw err;
  }

  await prisma.auditLog.create({
    data: {
      userId,
      action: "profile.phone_attach",
      entity: "User",
      entityId: userId,
    },
  });
  await recordDashboardEvent(userId, "contact_link_succeeded", {
    channel: "phone",
  });

  return { phone: phoneFormatted };
}
