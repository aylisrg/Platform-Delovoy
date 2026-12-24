// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { YandexMap } from "@/components/ui/yandex-map";

const props = {
  lat: 55.5,
  lon: 36.9,
  title: "Карта парка",
  address: "Селятино, Промышленная ул., 1",
};

let enterViewport: (() => void) | undefined;
const disconnect = vi.fn();

function stubBrowser({ mouse, saveData = false }: { mouse: boolean; saveData?: boolean }) {
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: mouse })));
  Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData, effectiveType: "4g" } });
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        enterViewport = () => callback([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect = disconnect;
    },
  );
}

const frame = () => screen.queryByTitle("Карта парка");

describe("YandexMap", () => {
  beforeEach(() => {
    enterViewport = undefined;
    disconnect.mockClear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("до прокрутки не грузит виджет, но показывает адрес и маршрут", () => {
    stubBrowser({ mouse: true });
    render(<YandexMap {...props} />);

    expect(frame()).toBeNull();
    expect(screen.getByText(props.address)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Построить маршрут" }).getAttribute("href")).toContain("mode=routes");
  });

  it("на устройстве с мышью подключает карту, когда блок появился на экране", () => {
    stubBrowser({ mouse: true });
    render(<YandexMap {...props} />);
    act(() => enterViewport?.());

    expect(frame()?.getAttribute("src")).toContain("yandex.ru/map-widget");
    expect(disconnect).toHaveBeenCalled();
  });

  it.each([
    ["на телефоне", { mouse: false }],
    ["при экономии трафика", { mouse: true, saveData: true }],
  ])("%s карта грузится только по нажатию", (_name, env) => {
    stubBrowser(env);
    render(<YandexMap {...props} />);
    expect(enterViewport).toBeUndefined();
    expect(frame()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Показать карту" }));
    expect(frame()).not.toBeNull();
  });

  it("убирает заглушку после загрузки и подсказывает маршрут, если карта зависла", () => {
    vi.useFakeTimers();
    stubBrowser({ mouse: false });
    render(<YandexMap {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Показать карту" }));
    expect(screen.getByRole("status").textContent).toContain("Загружаем");

    act(() => vi.advanceTimersByTime(12_000));
    expect(screen.getByRole("status").textContent).toContain("постройте маршрут");

    fireEvent.load(frame()!);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("с orgId маршрут остаётся маршрутом, карточка организации — отдельной ссылкой", () => {
    stubBrowser({ mouse: true });
    render(<YandexMap {...props} orgId="165904522406" />);

    expect(screen.getByRole("link", { name: "Построить маршрут" }).getAttribute("href")).toContain("mode=routes");
    expect(screen.getByRole("link", { name: "Открыть в Яндекс Картах" }).getAttribute("href")).toContain("/maps/org/165904522406/");
  });
});
