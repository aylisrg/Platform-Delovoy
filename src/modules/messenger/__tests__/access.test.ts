import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/permissions", () => ({ getUserAdminSections: vi.fn() }));

import { getUserAdminSections } from "@/lib/permissions";
import { canAccessChat, canArchiveChat, getStaffChatKinds } from "../access";

const sections = vi.mocked(getUserAdminSections);
const user = (id: string, role: "USER" | "MANAGER" | "ADMIN" | "SUPERADMIN") => ({ id, role }) as never;
const member = (userId: string, over: { leftAt?: Date | null; role?: "MEMBER" | "ADMIN" } = {}) => ({
  userId,
  leftAt: null,
  role: "MEMBER" as const,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  sections.mockResolvedValue([]);
});

describe("getStaffChatKinds", () => {
  it("без раздела «Мессенджер» обращений нет, даже если тематический раздел выдан", async () => {
    sections.mockResolvedValue(["gazebos", "tasks"]);
    expect(await getStaffChatKinds("m")).toEqual([]);
  });

  it("вид обращения открывается своим разделом", async () => {
    sections.mockResolvedValue(["messenger", "ps-park"]);
    expect(await getStaffChatKinds("m")).toEqual(["TOPIC_BOOKINGS"]);
    sections.mockResolvedValue(["messenger", "tasks", "rental"]);
    expect((await getStaffChatKinds("m")).sort()).toEqual(["SUPPORT", "TOPIC_CONTRACTS"]);
  });
});

describe("canAccessChat", () => {
  it("посторонний и вышедший участник не читают чат", async () => {
    const chat = { kind: "DIRECT" as const, participants: [member("a"), member("b", { leftAt: new Date() })] };
    expect(await canAccessChat(user("a", "USER"), chat)).toBe(true);
    expect(await canAccessChat(user("b", "USER"), chat)).toBe(false);
    expect(await canAccessChat(user("x", "ADMIN"), chat)).toBe(false);
  });

  it("сотрудник, отвечавший в обращении, теряет его вместе с разделом", async () => {
    const chat = {
      kind: "SUPPORT" as const,
      participants: [member("client"), member("staff", { role: "ADMIN" })],
    };
    sections.mockResolvedValue(["messenger", "tasks"]);
    expect(await canAccessChat(user("staff", "MANAGER"), chat)).toBe(true);
    sections.mockResolvedValue(["messenger"]);
    expect(await canAccessChat(user("staff", "MANAGER"), chat)).toBe(false);
  });

  it("собственное обращение сотрудника-клиента видно без разделов", async () => {
    const chat = { kind: "SUPPORT" as const, participants: [member("staff")] };
    expect(await canAccessChat(user("staff", "MANAGER"), chat)).toBe(true);
  });
});

describe("canArchiveChat", () => {
  it("группу архивирует её администратор, а не любой участник", () => {
    const chat = { kind: "GROUP" as const, participants: [member("boss", { role: "ADMIN" }), member("m")] };
    expect(canArchiveChat(user("boss", "USER"), chat)).toBe(true);
    expect(canArchiveChat(user("m", "USER"), chat)).toBe(false);
    expect(canArchiveChat(user("m", "ADMIN"), chat)).toBe(true);
  });
});
