import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockAuth = vi.fn();
vi.mock("@/lib/auth", () => ({ auth: () => mockAuth() }));
vi.mock("@/lib/permissions", async () => ({
  ...(await vi.importActual<typeof import("@/lib/permissions")>("@/lib/permissions")),
  getUserAdminAccess: async () => ({ role: "MANAGER", sections: ["ps-park"] }),
}));

const mockLogAudit = vi.fn();
vi.mock("@/lib/logger", () => ({ logAudit: (...args: unknown[]) => mockLogAudit(...args) }));

const service = vi.hoisted(() => ({
  getDayReport: vi.fn(),
  getTodayShift: vi.fn(),
  getUnfinishedPreviousShift: vi.fn(),
  openShift: vi.fn(),
  closeShift: vi.fn(),
  recordShiftHandover: vi.fn(),
}));
vi.mock("@/modules/ps-park/service", () => ({ ...service, PSBookingError: class extends Error {} }));

import { GET, POST } from "../route";

const get = (query = "") => GET(new NextRequest(`http://localhost/api/ps-park/shift${query}`));
const post = (body: unknown) =>
  POST(new NextRequest("http://localhost/api/ps-park/shift", { method: "POST", body: JSON.stringify(body) }));

describe("/api/ps-park/shift", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth.mockResolvedValue({ user: { id: "mgr-1", role: "MANAGER", name: "Аня" } });
    service.getTodayShift.mockResolvedValue(null);
    service.getDayReport.mockResolvedValue({ totalSessions: 0 });
    service.getUnfinishedPreviousShift.mockResolvedValue(null);
  });
  afterEach(() => vi.useRealTimers());

  it("без даты берёт московский день, а не UTC", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-23T22:30:00.000Z"), toFake: ["Date"] }); // 01:30 МСК 24-го
    await get();
    expect(service.getTodayShift).toHaveBeenCalledWith("2026-12-24");
  });

  it("отдаёт недоделанную смену прошлого дня вместе с сегодняшней", async () => {
    service.getUnfinishedPreviousShift.mockResolvedValue({ id: "s-1", date: "2026-12-23", status: "OPEN" });
    const body = await (await get("?date=2026-12-24")).json();
    expect(service.getUnfinishedPreviousShift).toHaveBeenCalledWith("2026-12-24");
    expect(body.data).toMatchObject({ shift: null, previous: { date: "2026-12-23" } });
  });

  it.each(["?date=вчера", "?date=2026-02-31"])("отклоняет дату %s", async (query) => {
    expect((await get(encodeURI(query))).status).toBe(422);
    expect(service.getDayReport).not.toHaveBeenCalled();
  });

  it("закрывает вчерашнюю смену с теми же правами, что сегодняшнюю", async () => {
    service.closeShift.mockResolvedValue({ id: "s-1", status: "CLOSED", cashTotal: 5000, cardTotal: 0 });
    const res = await post({ action: "close", date: "2026-12-23", notes: "забыли" });
    expect(res.status).toBe(200);
    expect(service.closeShift).toHaveBeenCalledWith("2026-12-23", "mgr-1", "Аня", "забыли");
    expect(mockLogAudit).toHaveBeenCalledWith(
      "mgr-1", "shift.close", "ShiftHandover", "s-1",
      expect.objectContaining({ date: "2026-12-23", cashTotal: 5000 })
    );
  });

  it.each([
    [{ action: "close" }],
    [{ action: "close", date: "23.12.2026" }],
    [{ action: "wipe", date: "2026-12-23" }],
    [{ action: "close", date: "2026-12-23", notes: { a: 1 } }],
    [null],
  ])("не пускает в сервис неверное тело %j", async (body) => {
    const res = await post(body);
    expect(res.status).toBe(422);
    expect(service.closeShift).not.toHaveBeenCalled();
  });
});
