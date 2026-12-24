import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/db", () => ({
  prisma: { task: { findUnique: vi.fn() } },
}));
vi.mock("@/lib/redis", () => ({ redis: {}, redisAvailable: false }));
vi.mock("@/modules/notifications/dispatch/channels/email", () => ({ EmailChannel: vi.fn() }));
vi.mock("../notify", () => ({ dispatchTaskEvent: vi.fn() }));

import { prisma } from "@/lib/db";
import { getPublicTask, trackingPath } from "../report-service";
import { getClientIp } from "../rate-limit";

const ID = "TASK-ABCDE";
const task = (overrides = {}) => ({
  publicId: ID,
  title: "Течёт кран у Анны",
  source: "WEB",
  deletedAt: null,
  reporterUserId: null,
  externalContact: { email: "Anna@x.ru" },
  createdAt: new Date("2026-12-01"),
  closedAt: null,
  column: { name: "В работе", isTerminal: false },
  comments: [{ body: "Мастер придёт в 10", createdAt: new Date(), author: { name: "Олег" } }],
  ...overrides,
});
const found = (overrides = {}) =>
  vi.mocked(prisma.task.findUnique).mockResolvedValue(task(overrides) as never);

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("AUTH_SECRET", "test-secret");
  found();
});

describe("getPublicTask", () => {
  it.each([
    ["без email", {}],
    ["с чужим email", { email: "other@x.ru" }],
    ["с чужим аккаунтом", { userId: "u2" }],
    ["с неверной подписью", { key: "x" }],
  ])("%s — только номер, статус и даты", async (_name, visitor) => {
    const data = await getPublicTask(ID, visitor);
    expect(data).toMatchObject({
      publicId: ID,
      columnName: "В работе",
      isReporter: false,
      title: null,
      visibleComments: [],
    });
    expect(JSON.stringify(data)).not.toMatch(/Анны|Мастер|Олег/);
  });

  it("если отправитель не оставил email, пустой email посетителя не подходит", async () => {
    found({ externalContact: { phone: "+79990000000" } });
    expect((await getPublicTask(ID, { email: "" }))?.isReporter).toBe(false);
    expect((await getPublicTask(ID, {}))?.isReporter).toBe(false);
  });

  it("ссылка из письма открывает обращение целиком", async () => {
    const path = trackingPath(ID);
    expect(path).not.toContain("@");
    const key = new URL(path, "http://localhost").searchParams.get("key")!;

    const data = await getPublicTask(ID, { key });
    expect(data).toMatchObject({ isReporter: true, title: "Течёт кран у Анны" });
    expect(data!.visibleComments).toHaveLength(1);

    // Подпись одного обращения не подходит к другому.
    const other = new URL(trackingPath("TASK-ZZZZZ"), "http://localhost").searchParams.get("key")!;
    expect((await getPublicTask(ID, { key: other }))?.isReporter).toBe(false);
  });

  it("совпавший email (без учёта регистра) и свой аккаунт дают полный вид", async () => {
    expect((await getPublicTask(ID, { email: "anna@X.ru " }))?.isReporter).toBe(true);
    found({ reporterUserId: "u1" });
    expect((await getPublicTask(ID, { userId: "u1" }))?.isReporter).toBe(true);
  });

  it("внутренняя задача по номеру не находится", async () => {
    found({ source: "MANUAL" });
    expect(await getPublicTask(ID, { email: "anna@x.ru" })).toBeNull();
  });
});

describe("getClientIp", () => {
  it("не верит началу X-Forwarded-For, которое задаёт клиент", () => {
    const req = new NextRequest("http://localhost/", {
      headers: { "x-forwarded-for": "6.6.6.6, 203.0.113.5", "x-real-ip": "203.0.113.5" },
    });
    expect(getClientIp(req)).toBe("203.0.113.5");
  });
});
