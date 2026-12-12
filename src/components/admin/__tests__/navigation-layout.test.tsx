// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import {
  defaultLayout,
  navigationGroups,
  persistLayout,
  toggleFavorite,
  useNavigationLayout,
} from "../navigation-layout";
import { ALL_NAVIGATION } from "../navigation";
afterEach(() => {
  cleanup();
  localStorage.clear();
});
it("groups only authorized park items and preserves custom order", () => {
  const items = ALL_NAVIGATION.filter((item) =>
    ["tasks", "cafe"].includes(item.section),
  );
  const layout = {
    order: ["custom"],
    groups: [
      {
        id: "custom",
        label: "Моя смена",
        itemIds: ["tasks", "payments", "cafe"],
      },
    ],
  };
  expect(navigationGroups(layout, items)).toEqual([
    {
      id: "custom",
      label: "Моя смена",
      items: [
        items.find((item) => item.section === "tasks"),
        items.find((item) => item.section === "cafe"),
      ],
    },
  ]);
});
it("updates both navigation consumers immediately when a favorite changes", () => {
  persistLayout(defaultLayout());
  function Menu({ name }: { name: string }) {
    const layout = useNavigationLayout();
    return (
      <p>
        {name}: {layout.favorites?.join(",") || "empty"}
      </p>
    );
  }
  render(
    <>
      <Menu name="Desktop" />
      <Menu name="Mobile" />
    </>,
  );
  act(() => toggleFavorite("cafe"));
  expect(screen.getByText("Desktop: cafe")).toBeTruthy();
  expect(screen.getByText("Mobile: cafe")).toBeTruthy();
  expect(
    JSON.parse(localStorage.getItem("admin-sidebar-layout")!).favorites,
  ).toEqual(["cafe"]);
  act(() => toggleFavorite("cafe"));
  expect(screen.getByText("Mobile: empty")).toBeTruthy();
});
