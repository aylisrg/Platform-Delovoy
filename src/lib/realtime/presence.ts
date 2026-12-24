/**
 * Presence tracking — detects online users for push-or-SSE routing.
 *
 * Mechanism: each SSE connection calls markOnline(userId, connId) and sends
 * a keepalive every 30 s that refreshes the heartbeat key (EX 60).
 * isOnline(userId) checks that heartbeat key — no key → offline.
 *
 * Все ключи живут не дольше HB_TTL без обновления: процесс, упавший вместе с
 * соединениями, не вызывает markOffline и иначе оставлял бы их навсегда.
 *
 * Fallback: if Redis is unavailable, all users are considered offline
 * (push notifications will be sent; duplicates are acceptable in dev).
 */

import { redis, redisAvailable } from "@/lib/redis";

const HB_TTL = 60; // seconds; refreshed every 30 s via SSE keepalive
const ADMINS_KEY = "presence:admin";

const userKey = (userId: string) => `presence:user:${userId}`;
const adminKey = (userId: string) => `presence:admin:${userId}`;

/** Отметить соединение живым — и при подключении, и на каждом keepalive. */
async function touch(key: string, connId: string): Promise<void> {
  await Promise.all([
    redis.sadd(key, connId),
    redis.expire(key, HB_TTL),
    // SET, а не EXPIRE: после сбоя Redis ключа уже нет, и EXPIRE его не вернёт.
    redis.set(`${key}:hb`, connId, "EX", HB_TTL),
  ]);
}

/** Снять соединение; true — у пользователя не осталось открытых вкладок. */
async function release(key: string, connId: string): Promise<boolean> {
  await redis.srem(key, connId);
  const remaining = await redis.scard(key);
  if (remaining > 0) return false;
  await redis.del(`${key}:hb`);
  return true;
}

/** Call on SSE connect. connId should be a random UUID per connection. */
export async function markOnline(userId: string, connId: string): Promise<void> {
  if (!redisAvailable) return;
  try {
    await touch(userKey(userId), connId);
  } catch { /* silent — presence is best-effort */ }
}

/** Call on SSE disconnect. */
export async function markOffline(userId: string, connId: string): Promise<void> {
  if (!redisAvailable) return;
  try {
    await release(userKey(userId), connId);
  } catch { /* silent */ }
}

/** Returns true if the user has an active SSE connection. */
export async function isOnline(userId: string): Promise<boolean> {
  if (!redisAvailable) return false;
  try {
    const exists = await redis.exists(`${userKey(userId)}:hb`);
    return exists === 1;
  } catch {
    return false;
  }
}

/** Mark an admin user's SSE connection for admin-specific presence. */
export async function markAdminOnline(userId: string, connId: string): Promise<void> {
  if (!redisAvailable) return;
  try {
    await Promise.all([
      touch(adminKey(userId), connId),
      redis.sadd(ADMINS_KEY, userId),
      redis.expire(ADMINS_KEY, HB_TTL),
    ]);
  } catch { /* silent */ }
}

export async function markAdminOffline(userId: string, connId: string): Promise<void> {
  if (!redisAvailable) return;
  try {
    const last = await release(adminKey(userId), connId);
    if (last) await redis.srem(ADMINS_KEY, userId);
  } catch { /* silent */ }
}

export async function isAnyAdminOnline(): Promise<boolean> {
  if (!redisAvailable) return false;
  try {
    const count = await redis.scard(ADMINS_KEY);
    return count > 0;
  } catch {
    return false;
  }
}
