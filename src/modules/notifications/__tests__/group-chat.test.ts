import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    module: { findUnique: vi.fn() },
    moduleNotificationRecipient: { count: vi.fn().mockResolvedValue(0) },
  },
}));

import { prisma } from "@/lib/db";
import { resolveGroupChat } from "../audience";

function configs(bySlug: Record<string, Record<string, unknown>>) {
  vi.mocked(prisma.module.findUnique).mockImplementation((async ({ where }: { where: { slug: string } }) => ({
    config: bySlug[where.slug] ?? {},
  })) as never);
}

beforeEach(() => vi.stubEnv("TELEGRAM_ADMIN_CHAT_ID", ""));

describe("resolveGroupChat — общий админ-чат как запасной", () => {
  it("обычный модуль без своего чата пишет в общий", async () => {
    configs({ system: { telegramAdminChatId: "-100" } });
    expect(await resolveGroupChat("rental", undefined)).toMatchObject({ send: true, chatId: "-100" });
  });

  it("«НеДеловой» в общий чат не попадает: там люди без доступа к разделу", async () => {
    configs({ system: { telegramAdminChatId: "-100" } });
    expect(await resolveGroupChat("nedelovoy", undefined)).toMatchObject({ send: false, reason: "no_chat_configured" });
  });

  it("собственный чат «НеДелового» работает", async () => {
    configs({ system: { telegramAdminChatId: "-100" }, nedelovoy: { telegramAdminChatId: "-200" } });
    expect(await resolveGroupChat("nedelovoy", undefined)).toMatchObject({ send: true, chatId: "-200" });
  });
});
