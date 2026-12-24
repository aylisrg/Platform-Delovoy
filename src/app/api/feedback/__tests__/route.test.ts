import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => ({ user: { id: "u1", role: "USER" } })) }));
vi.mock("@/lib/db", () => ({ prisma: { feedbackItem: { update: vi.fn() } } }));
vi.mock("@/modules/feedback/service", () => ({
  createFeedback: vi.fn(async () => ({ id: "f1" })),
  listFeedback: vi.fn(),
  RateLimitError: class extends Error {},
  OfficeNotFoundError: class extends Error {},
}));
vi.mock("@/modules/feedback/file-storage", () => ({
  saveScreenshot: vi.fn(),
  getScreenshotPath: vi.fn(),
}));
vi.mock("@/modules/feedback/telegram", () => ({ sendUrgentFeedbackAlert: vi.fn() }));

import { saveScreenshot } from "@/modules/feedback/file-storage";
import { POST } from "../route";

const post = async () => {
  const form = new FormData();
  form.set("type", "BUG");
  form.set("description", "Не открывается страница");
  form.set("pageUrl", "/cafe");
  form.set("isUrgent", "false");
  form.set("screenshot", new File(["x"], "a.png", { type: "image/png" }));
  const res = await POST(new NextRequest("http://localhost/api/feedback", { method: "POST", body: form }));
  return { status: res.status, data: (await res.json()).data };
};

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));

it("обращение принято, но ответ честно говорит, что снимок не сохранён", async () => {
  vi.mocked(saveScreenshot).mockRejectedValueOnce(new Error("EACCES"));
  expect(await post()).toMatchObject({ status: 201, data: { screenshotFailed: true, screenshotUrl: null } });

  vi.mocked(saveScreenshot).mockResolvedValueOnce("f1.png");
  expect(await post()).toMatchObject({ status: 201, data: { screenshotFailed: false } });
});
