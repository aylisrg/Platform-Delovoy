import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { processBusinessOverviewAnnouncement } from "../business-overview-announcement";

const m = vi.hoisted(() => ({
  launch: { findUnique: vi.fn(), createMany: vi.fn(), updateMany: vi.fn() },
  log: { findMany: vi.fn(), createMany: vi.fn(), updateMany: vi.fn(), update: vi.fn(), count: vi.fn() },
  users: vi.fn(), channel: vi.fn(), viewer: vi.fn(), telegramReady: vi.fn(), preference: vi.fn(), send: vi.fn(),
}));
vi.mock("@/lib/db", () => {
  const db = { releaseAnnouncement: m.launch, notificationLog: m.log, user: { findMany: m.users }, userNotificationChannel: { findFirst: m.channel } };
  return { prisma: { ...db, $transaction: (fn: (tx: typeof db) => unknown) => fn(db) } };
});
vi.mock("@/lib/telegram/client", () => ({ sendTelegramMessageOnce: m.send }));
vi.mock("@/modules/analytics/business-access", () => ({ getBusinessViewer: m.viewer }));
vi.mock("@/modules/analytics/business-reports", () => ({ businessTelegramReady: m.telegramReady }));
vi.mock("../dispatch/preferences", () => ({ loadEffectivePreference: m.preference }));
vi.mock("../release-notify", () => ({ RELEASE_EVENT_TYPE: "system.release" }));

const now = new Date("2026-12-10T09:00:00Z");
const prefs = { enabled: true, timezone: "Europe/Moscow", channelKinds: [], dndUntil: null };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXTAUTH_URL", "https://delovoy-park.ru");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("STAGING_LOCKDOWN", "false");
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "test-token");
  m.launch.findUnique.mockResolvedValue({ source: "business-home:open" });
  m.launch.createMany.mockResolvedValue({ count: 1 });
  m.users.mockResolvedValue([{ id: "alice" }]);
  m.log.findMany.mockResolvedValue([{ id: "row", userId: "alice" }]);
  m.viewer.mockResolvedValue({ id: "alice", telegramId: "123" });
  m.telegramReady.mockResolvedValue(true);
  m.preference.mockResolvedValue(prefs);
  m.log.updateMany.mockResolvedValue({ count: 1 });
  m.send.mockResolvedValue({ ok: true, result: { message_id: 45 } });
});
afterEach(() => vi.unstubAllEnvs());

it("freezes only eligible admins at launch and stores a receipt for the private Mini App button", async () => {
  m.launch.findUnique.mockResolvedValue(null);
  await processBusinessOverviewAnnouncement(now);
  expect(m.users.mock.calls[0][0].where).toMatchObject({
    mergedIntoUserId: null, telegramId: { not: null },
    OR: [{ role: "SUPERADMIN" }, { role: "ADMIN", adminPermissions: { some: { section: "analytics" } } }],
    notificationEventPrefs: { none: { eventType: "system.release", enabled: false } },
  });
  expect(m.log.createMany.mock.calls[0][0].data).toMatchObject([{ userId: "alice", message: "ready" }]);
  expect(m.send).toHaveBeenCalledWith(expect.objectContaining({ chat_id: "123",
    text: expect.stringContaining("На главной Mini App появился раздел «Бизнес парка»"),
    reply_markup: { inline_keyboard: [[{ text: "Открыть Бизнес парка", web_app: { url: "https://delovoy-park.ru/webapp" } }]] },
  }));
  expect(m.log.update.mock.calls[0][0].data).toMatchObject({ status: "SENT", message: "receipt:45" });
});
it("does not recreate launch recipients after another cron wins registration or delivery", async () => {
  m.launch.findUnique.mockResolvedValue(null);
  m.launch.createMany.mockResolvedValue({ count: 0 });
  m.log.updateMany.mockResolvedValue({ count: 0 });
  await processBusinessOverviewAnnouncement(now);
  expect(m.users).not.toHaveBeenCalled();
  expect(m.send).not.toHaveBeenCalled();
});
it.each(["revoked", "unlinked", "unsubscribed", "channel disabled", "other channels", "quiet hours", "DND"])("respects %s before sending", async reason => {
  if (reason === "revoked") m.viewer.mockResolvedValue(null);
  if (reason === "unlinked") m.telegramReady.mockResolvedValue(false);
  if (reason === "unsubscribed") m.preference.mockResolvedValue({ ...prefs, enabled: false });
  if (reason === "channel disabled") m.channel.mockResolvedValue({ isActive: false });
  if (reason === "other channels") m.preference.mockResolvedValue({ ...prefs, channelKinds: ["EMAIL"] });
  if (reason === "quiet hours") m.preference.mockResolvedValue({ ...prefs, quietHoursFrom: "11:00", quietHoursTo: "13:00" });
  if (reason === "DND") m.preference.mockResolvedValue({ ...prefs, dndUntil: new Date("2026-12-11") });
  await processBusinessOverviewAnnouncement(now);
  expect(m.send).not.toHaveBeenCalled();
  if (reason === "DND" || reason === "quiet hours") expect(m.log.updateMany).not.toHaveBeenCalled();
});
it.each([
  [{ ok: false, notSubmitted: true }, { message: "ready", error: "NOT_SUBMITTED" }],
  [{ ok: false, status: 429 }, { message: "ready", error: "RATE_LIMITED" }],
  [{ ok: false, status: 502 }, { message: "delivery unknown", status: "PENDING" }],
  [{ ok: true, result: {} }, { message: "delivery unknown", status: "PENDING" }],
  [{ ok: false, status: 403 }, { message: "rejected", status: "FAILED" }],
])("persists only confirmed deliveries and retries explicit rate limits", async (response, expected) => {
  m.send.mockResolvedValue(response);
  await processBusinessOverviewAnnouncement(now);
  expect(m.log.update.mock.calls[0][0].data).toMatchObject(expected);
});
it("keeps an ambiguous transport exception out of automatic retries", async () => {
  m.send.mockRejectedValue(new Error("network timeout"));
  await processBusinessOverviewAnnouncement(now);
  expect(m.log.update.mock.calls[0][0].data).toEqual({ status: "PENDING", message: "delivery unknown", error: "NO_RECEIPT" });
});
it("runs only on the active production site and never expands a closed audience", async () => {
  vi.stubEnv("NEXTAUTH_URL", "https://staging.delovoy-park.ru");
  await processBusinessOverviewAnnouncement(now);
  expect(m.launch.findUnique).not.toHaveBeenCalled();
  vi.stubEnv("NEXTAUTH_URL", "https://delovoy-park.ru");
  vi.stubEnv("STAGING_LOCKDOWN", "true");
  await processBusinessOverviewAnnouncement(now);
  expect(m.launch.findUnique).not.toHaveBeenCalled();
  vi.stubEnv("STAGING_LOCKDOWN", "false");
  m.launch.findUnique.mockResolvedValue({ source: "business-home:closed" });
  await processBusinessOverviewAnnouncement(now);
  expect(m.log.findMany).not.toHaveBeenCalled();
});
it("keeps an in-flight batch open and closes the launch after the last row is handled", async () => {
  m.log.findMany.mockResolvedValue([]);
  m.log.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
  await processBusinessOverviewAnnouncement(now);
  expect(m.launch.updateMany).not.toHaveBeenCalled();
  await processBusinessOverviewAnnouncement(now);
  expect(m.launch.updateMany).toHaveBeenCalledTimes(1);
});

it("reopens only the original unknown rows after a manual request wins the claim", async () => {
  m.launch.findUnique.mockResolvedValue({ source: "business-home:retry-requested" });
  m.launch.updateMany.mockResolvedValue({ count: 1 });
  await processBusinessOverviewAnnouncement(now);
  expect(m.log.updateMany).toHaveBeenCalledWith({
    where: { entityId: "miniapp-business-overview-v1", eventType: "system.release", channel: "TELEGRAM",
      moduleSlug: "analytics", status: "PENDING", message: "delivery unknown", sentAt: null, error: null },
    data: { message: "ready", error: "RECOVERY_REQUESTED" },
  });
  expect(m.users).not.toHaveBeenCalled();
  m.launch.updateMany.mockResolvedValue({ count: 0 });
  m.log.findMany.mockResolvedValue([]);
  m.log.updateMany.mockClear();
  await processBusinessOverviewAnnouncement(now);
  expect(m.log.updateMany).not.toHaveBeenCalled();
});

it("keeps an unknown send visible and closes recovery separately from the launch", async () => {
  m.launch.findUnique.mockResolvedValue({ source: "business-home:recovery" });
  m.log.findMany.mockResolvedValue([]);
  m.log.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
  await processBusinessOverviewAnnouncement(now);
  expect(m.log.count.mock.calls[0][0].where.message.in).toContain("delivery unknown");
  expect(m.launch.updateMany).not.toHaveBeenCalled();
  await processBusinessOverviewAnnouncement(now);
  expect(m.launch.updateMany).toHaveBeenCalledWith({
    where: { version: "miniapp-business-overview-v1", source: "business-home:recovery" },
    data: { source: "business-home:recovery-closed" },
  });
  expect(m.send).not.toHaveBeenCalled();
});
