// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ActiveSession } from "@/modules/ps-park/types";

const card = vi.hoisted(() => ({ onAdded: undefined as (() => void) | undefined }));
vi.mock("@/lib/sound", () => ({ playSessionEndingAlert: vi.fn() }));
vi.mock("../add-items-button", () => ({
  AddItemsButton: ({ onAdded }: { onAdded?: () => void }) => {
    card.onAdded = onAdded;
    return null;
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { ActiveSessionsPanel } from "../active-sessions-panel";

const session = (totalBill: number) =>
  ({
    bookingId: "b-1",
    resourceName: "Стол 1",
    clientName: "Иван",
    startTime: new Date(Date.now() - 3_600_000).toISOString(),
    endTime: new Date(Date.now() + 7_200_000).toISOString(),
    alertMinutes: 10,
    pricePerHour: 100,
    billedHours: 1,
    hoursCost: 100,
    items: [],
    itemsTotal: 0,
    totalBill,
  }) as unknown as ActiveSession;

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ json: async () => ({ success: true, data: [session(777)] }) })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("показывает новый список после router.refresh()", () => {
  const { rerender } = render(<ActiveSessionsPanel initialSessions={[session(500)]} />);
  rerender(<ActiveSessionsPanel initialSessions={[session(900)]} />);
  expect(screen.getByText("900 ₽")).toBeTruthy();
});

it("добавленный товар сразу попадает в счёт карточки", async () => {
  render(<ActiveSessionsPanel initialSessions={[session(500)]} />);
  await act(async () => card.onAdded?.());
  expect(screen.getByText("777 ₽")).toBeTruthy();
});
