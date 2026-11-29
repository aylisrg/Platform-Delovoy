// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { RentalPageContent } from "../rental-page-content";
import { OfficesSection } from "@landing/components/offices-section";
import type { PublicOffice } from "@/modules/rental/types";
vi.mock("@/lib/metrika", () => ({ reachGoal: vi.fn() }));
vi.mock("@/lib/funnel-beacon", () => ({ sendFunnelBeacon: vi.fn() }));
afterEach(cleanup);
const offices: PublicOffice[] = [
  { id: "a", number: "101", building: 1, floor: 1, area: 20, pricePerMonth: 0, status: "AVAILABLE" },
  { id: "b", number: "101", building: 2, floor: 1, area: 25, pricePerMonth: 15000, status: "AVAILABLE" },
];
it("различает корпуса, нулевой и указанный тариф, не обещает заполненность", () => {
  render(<RentalPageContent offices={offices} />);
  expect(screen.getByText("Корпус 1 · 1 этаж")).toBeTruthy();
  expect(screen.getByText("Корпус 2 · 1 этаж")).toBeTruthy();
  expect(screen.getByText("Стоимость по запросу")).toBeTruthy();
  expect(screen.getByText(/15\s000 ₽/)).toBeTruthy();
  expect(screen.queryByText("0 ₽")).toBeNull();
  expect(screen.getByText("Свободных помещений: 2")).toBeTruthy();
  expect(screen.queryByText("Почти все помещения заняты")).toBeNull();
  expect(screen.getByText("Офис №101 · корпус 2, 1 эт.")).toBeTruthy();
});
it.each([null, []] as const)("главная и каталог показывают честное состояние: %j", (data) => {
  render(<><OfficesSection availableCount={data === null ? null : 0} /><RentalPageContent offices={data === null ? null : []} /></>);
  if (data === null) {
    expect(screen.getByText("Уточните доступность")).toBeTruthy();
    expect(screen.getByText("Не удалось загрузить каталог")).toBeTruthy();
    expect(screen.queryByText("Сейчас свободных помещений нет")).toBeNull();
  } else {
    expect(screen.getByText("Сейчас свободных помещений нет")).toBeTruthy();
    expect(screen.getByText("Лист ожидания")).toBeTruthy();
  }
});
it("при наличии офисов главная предлагает каталог и подбор, а не лист ожидания", () => {
  const { container } = render(<OfficesSection availableCount={2} />);
  const section = within(container);
  expect(section.getByText("Свободных помещений: 2")).toBeTruthy();
  expect(section.getByRole("link", { name: "Посмотреть помещения и цены" }).getAttribute("href")).toBe("/rental");
  expect(section.queryByText("СДАН")).toBeNull();
  expect(section.queryByText("Лист ожидания")).toBeNull();
});

it.each([0, 2])("заявка с главной сообщает менеджеру верный контекст при %i свободных офисах", async (availableCount) => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", fetchMock);
  try {
    const { fireEvent } = await import("@testing-library/react");
    render(<OfficesSection availableCount={availableCount} />);
    fireEvent.change(screen.getByPlaceholderText("Ваше имя"), { target: { value: "Иван" } });
    fireEvent.change(screen.getByPlaceholderText("Телефон"), { target: { value: "+79991234567" } });
    fireEvent.click(screen.getByRole("button", { name: availableCount === 0 ? "Записаться в лист ожидания" : "Оставить заявку" }));
    await screen.findByText("Заявка принята");
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(payload.message).toBe(availableCount === 0 ? "Лист ожидания (нет свободных офисов)" : "Заявка на подбор офиса с главной");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("filters by budget without treating an unknown price as free and preserves selection", () => {
  history.replaceState(null, "", "/rental?budget=20000");
  render(<RentalPageContent offices={offices} />);
  expect(screen.queryByText("Стоимость по запросу")).toBeNull();
  expect(screen.getByText("Найдено: 1 · Только офисы с указанной ценой")).toBeTruthy();
  history.replaceState(null, "", "/");
});
