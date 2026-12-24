// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { HeroVideo } from "../hero-video";

let root: Root | null = null;

function setDevice({ wide, reducedMotion = false, saveData = false }: { wide: boolean; reducedMotion?: boolean; saveData?: boolean }) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width") ? wide : reducedMotion,
  }));
  Object.defineProperty(navigator, "connection", { value: { saveData }, configurable: true });
}

async function render() {
  vi.useFakeTimers();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  root = createRoot(container);
  await act(async () => root?.render(<HeroVideo />));
  const beforeLoad = container.querySelector("video");
  await act(async () => vi.runAllTimers());
  return { beforeLoad, video: container.querySelector("video") };
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("HeroVideo", () => {
  it("на большом экране появляется, но не раньше загрузки страницы", async () => {
    setDevice({ wide: true });
    const { beforeLoad, video } = await render();
    expect(beforeLoad).toBeNull();
    expect(video).not.toBeNull();
  });

  it.each([
    ["телефон", { wide: false }],
    ["reduced motion", { wide: true, reducedMotion: true }],
    ["экономия трафика", { wide: true, saveData: true }],
  ])("не скачивается: %s", async (_name, device) => {
    setDevice(device);
    expect((await render()).video).toBeNull();
  });
});
