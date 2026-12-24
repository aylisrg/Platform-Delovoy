import { describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { unchangedBookingWhere, updateUnchangedBooking } from "../write-guard";

const booking = { id: "bk-1", status: "CONFIRMED" as const, updatedAt: new Date("2026-10-28T08:00:00.000Z") };
const db = (update: ReturnType<typeof vi.fn>) => ({ booking: { update } }) as never;

describe("updateUnchangedBooking", () => {
  it("пишет только в строку с прочитанными статусом и updatedAt", async () => {
    const update = vi.fn().mockResolvedValue({ ...booking, status: "CHECKED_IN" });

    const result = await updateUnchangedBooking(db(update), booking, { status: "CHECKED_IN" });

    expect(update).toHaveBeenCalledWith({ where: unchangedBookingWhere(booking), data: { status: "CHECKED_IN" } });
    expect(unchangedBookingWhere(booking)).toEqual(booking);
    expect(result).toMatchObject({ status: "CHECKED_IN" });
  });

  it("возвращает null, если бронь успели изменить (P2025)", async () => {
    const update = vi.fn().mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("not found", { code: "P2025", clientVersion: "6" })
    );
    await expect(updateUnchangedBooking(db(update), booking, {})).resolves.toBeNull();
  });

  it("остальные ошибки БД не прячет", async () => {
    const update = vi.fn().mockRejectedValue(new Error("connection lost"));
    await expect(updateUnchangedBooking(db(update), booking, {})).rejects.toThrow("connection lost");
  });
});
