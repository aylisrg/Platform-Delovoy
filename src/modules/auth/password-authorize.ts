import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import { CredentialsSignin } from "next-auth";
import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { redis, redisAvailable } from "@/lib/redis";
import { logAuthEvent } from "@/lib/audit";
import { getClientIp } from "@/lib/client-ip";
import { returnAttempt, takeAttempt, type AttemptTier } from "@/lib/rate-limit";
import { SIGN_IN_RATE_LIMITED } from "@/lib/sign-in-result";

const SCOPE = "login";
const WINDOW_SECONDS = 5 * 60;
const KNOWN_PLACE_TTL_SECONDS = 30 * 24 * 3600;

export class LoginRateLimitedError extends CredentialsSignin {
  code = SIGN_IN_RATE_LIMITED;
}

/**
 * Лимиты неудачных входов. Общий счётчик IP — мягкий: за одним адресом
 * мобильного оператора (CGNAT) сидят сотни людей.
 */
function loginTiers(email: string, ip: string, knownPlace: boolean): AttemptTier[] {
  const tiers: AttemptTier[] = [
    { name: "ip-email", subject: `${ip}|${email}`, limit: 5, windowSeconds: WINDOW_SECONDS },
    { name: "ip", subject: ip, limit: 60, windowSeconds: WINDOW_SECONDS },
  ];
  // Счётчик адреса ловит перебор с многих IP. Место, откуда в этот аккаунт
  // уже входили, под него не попадает: иначе посторонний, перебирая пароль,
  // держал бы закрытым вход самому владельцу.
  if (!knownPlace) {
    tiers.push({ name: "email", subject: email, limit: 30, windowSeconds: WINDOW_SECONDS });
  }
  return tiers;
}

function knownPlaceKey(email: string, ip: string): string {
  return `login:known:${createHash("sha256").update(`${ip}|${email}`).digest("hex").slice(0, 32)}`;
}

async function isKnownPlace(email: string, ip: string): Promise<boolean> {
  if (!redisAvailable) return false;
  try {
    return (await redis.exists(knownPlaceKey(email, ip))) === 1;
  } catch {
    return false;
  }
}

async function rememberPlace(email: string, ip: string): Promise<void> {
  if (!redisAvailable) return;
  try {
    await redis.set(knownPlaceKey(email, ip), "1", "EX", KNOWN_PLACE_TTL_SECONDS);
  } catch {
    // Не критично: в следующий раз место просто не будет считаться знакомым.
  }
}

/**
 * authorize() провайдера "credentials" (email + пароль). Вынесен из
 * src/lib/auth.ts, чтобы проверяться без NextAuth и PrismaAdapter.
 */
export async function authorizePassword(
  credentials: Partial<Record<"email" | "password", unknown>> | undefined,
  request: Pick<Request, "headers">,
): Promise<User | null> {
  const { email: rawEmail, password } = credentials ?? {};
  if (typeof rawEmail !== "string" || typeof password !== "string") return null;
  if (!rawEmail || !password) return null;

  const email = rawEmail.toLowerCase().trim();
  const ip = getClientIp(request);
  const tiers = loginTiers(email, ip, await isKnownPlace(email, ip));

  // До запроса в БД и bcrypt: лимит бережёт и пароль, и процессор.
  const attempt = await takeAttempt(SCOPE, tiers);
  if (!attempt.allowed) throw new LoginRateLimitedError();

  const user = await prisma.user.findUnique({ where: { email } });

  if (!user || !user.passwordHash) {
    await logAuthEvent("auth.signin.failure", user?.id ?? null, {
      provider: "credentials",
      reason: "USER_NOT_FOUND_OR_NO_PASSWORD",
    });
    return null;
  }

  if (!(await bcrypt.compare(password, user.passwordHash))) {
    await logAuthEvent("auth.signin.failure", user.id, {
      provider: "credentials",
      reason: "BAD_PASSWORD",
    });
    return null;
  }

  await returnAttempt(SCOPE, tiers);
  await rememberPlace(email, ip);
  return user;
}
