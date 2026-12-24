// @vitest-environment jsdom
//
// Правка меню: избранное не теряется, раздел не выпадает из своей группы.
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { closestCenter, type DndContext, type DragOverEvent } from "@dnd-kit/core";

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/dashboard" }));
vi.mock("../live-provider", () => ({
  useAdminLive: () => ({ sections: ["dashboard", "cafe", "gazebos", "tasks"], badgeCounts: {} }),
}));

const dnd = vi.hoisted(() => ({ props: null as unknown }));
vi.mock("@dnd-kit/core", async () => {
  const actual = await vi.importActual<typeof import("@dnd-kit/core")>("@dnd-kit/core");
  return {
    ...actual,
    DndContext: (props: { children: ReactNode }) => {
      dnd.props = props;
      return <actual.DndContext {...props} />;
    },
  };
});

import { Sidebar } from "../sidebar";
import { getLayoutSnapshot, persistLayout } from "../navigation-layout";

const LAYOUT = {
  order: ["dashboard", "ops", "tasks"],
  groups: [
    { id: "ops", label: "Операции", itemIds: ["cafe"] },
    { id: "other", label: "Прочее", itemIds: ["gazebos"] },
  ],
  favorites: ["cafe", "tasks"],
};

beforeEach(() => persistLayout({ ...structuredClone(LAYOUT), order: [...LAYOUT.order, "other"] }));
afterEach(() => {
  cleanup();
  localStorage.clear();
});

const dragOver = (active: string, over: string) =>
  act(() =>
    (dnd.props as ComponentProps<typeof DndContext>).onDragOver!({
      active: { id: active },
      over: { id: over },
    } as unknown as DragOverEvent),
  );
const groupItems = (id: string) => getLayoutSnapshot().groups.find((g) => g.id === id)?.itemIds;

it("единственный раздел группы, сдвинутый чуть вверх, оказывается над своей же группой", () => {
  // Шапка группы 36px, строка 40px: ближайший центр — уже группа, а не строка.
  const rect = (top: number, height: number) => ({ top, height, left: 0, width: 200, bottom: top + height, right: 200 });
  const rects = new Map([["ops", rect(0, 76)], ["cafe", rect(36, 40)]]);
  const [nearest] = closestCenter({
    active: {} as never,
    collisionRect: rect(24, 40),
    droppableRects: rects,
    droppableContainers: [{ id: "ops" }, { id: "cafe" }] as never,
    pointerCoordinates: null,
  });
  expect(nearest.id).toBe("ops");
});

it("перетаскивание над своей группой не выкидывает раздел из неё", () => {
  render(<Sidebar />);
  dragOver("cafe", "ops");
  expect(groupItems("ops")).toEqual(["cafe"]);
  expect(getLayoutSnapshot().order).not.toContain("cafe");
});

it("перетаскивание в другую группу переносит раздел", () => {
  render(<Sidebar />);
  dragOver("cafe", "other");
  expect(groupItems("ops")).toEqual([]);
  expect(groupItems("other")).toEqual(["gazebos", "cafe"]);
});

it("избранное переживает удаление группы и перемещение разделов", () => {
  render(<Sidebar />);
  fireEvent.click(screen.getByTitle(/Настроить/));

  const moves = screen.getAllByTitle("Переместить в группу");
  fireEvent.change(moves.at(-1)!, { target: { value: "ops" } });
  expect(getLayoutSnapshot().favorites).toEqual(["cafe", "tasks"]);

  fireEvent.change(screen.getAllByTitle("Переместить в группу")[0], { target: { value: "" } });
  expect(getLayoutSnapshot().favorites).toEqual(["cafe", "tasks"]);

  fireEvent.click(screen.getAllByTitle("Удалить группу")[0]);
  expect(getLayoutSnapshot().favorites).toEqual(["cafe", "tasks"]);
});
