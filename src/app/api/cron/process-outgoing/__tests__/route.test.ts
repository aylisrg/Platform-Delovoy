import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/modules/notifications/dispatch/dispatcher", () => ({
  processOutgoing: vi.fn(),
}));
vi.mock("@/lib/logger", () => ({
  log: { info: vi.fn(), error: vi.fn() },
  logHeartbeat: vi.fn(),
}));

import { processOutgoing } from "@/modules/notifications/dispatch/dispatcher";
import { log, logHeartbeat } from "@/lib/logger";
import { GET } from "../route";

const mockedProcess = vi.mocked(processOutgoing);

function makeReq(token: string | null): NextRequest {
  const headers: Record<string, string> = token === null ? {} : { authorization: `Bearer ${token}` };
  return new NextRequest("http://localhost/api/cron/process-outgoing", { method: "GET", headers });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = "test-cron-secret";
  mockedProcess.mockResolvedValue({ sent: 0, failed: 0 } as never);
});

describe("GET /api/cron/process-outgoing", () => {
  it("returns 503 when CRON_SECRET is not configured", async () => {
    delete process.env.CRON_SECRET;
    const res = await GET(makeReq("anything"));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
    expect(mockedProcess).not.toHaveBeenCalled();
  });

  it("returns 401 when token is missing or wrong", async () => {
    for (const req of [makeReq(null), makeReq("wrong")]) {
      const res = await GET(req);
      expect(res.status).toBe(401);
      const body = await res.json();
      expect(body.error.code).toBe("UNAUTHORIZED");
    }
    expect(mockedProcess).not.toHaveBeenCalled();
  });

  it("accepts token via Authorization Bearer header", async () => {
    const req = new NextRequest("http://localhost/api/cron/process-outgoing", {
      method: "GET",
      headers: { authorization: "Bearer test-cron-secret" },
    });
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(mockedProcess).toHaveBeenCalledTimes(1);
  });

  it("happy path: processes an outgoing batch of up to 100", async () => {
    mockedProcess.mockResolvedValue({ sent: 7, failed: 1 } as never);
    const res = await GET(makeReq("test-cron-secret"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(mockedProcess).toHaveBeenCalledWith(100);
    expect(body.data).toMatchObject({ sent: 7, failed: 1 });
  });

  it("прогон отмечается в строке heartbeat, а не новой записью журнала", async () => {
    await GET(makeReq("test-cron-secret"));
    expect(logHeartbeat).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logHeartbeat).mock.calls[0][0]).toBe("cron.processOutgoing");
    expect(log.info).not.toHaveBeenCalled();
  });

  it("returns 500 when processOutgoing throws", async () => {
    mockedProcess.mockRejectedValue(new Error("dispatch failed"));
    const res = await GET(makeReq("test-cron-secret"));
    expect(res.status).toBe(500);
  });
});

describe("#1074: query ?token= is not accepted", () => {
  it("returns 401 for a valid secret passed only as ?token=", async () => {
    const secret = process.env.CRON_SECRET ?? "";
    const req = new NextRequest(`http://localhost/api/cron/process-outgoing?token=${encodeURIComponent(secret)}`, { method: "GET" });
    const res = await GET(req);
    expect(res.status).toBe(401);
  });
});
