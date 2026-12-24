// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { DashboardGrid } from "../dashboard-grid";

const cards = (...ids: string[]) => ids.map((id) => ({ id, node: <p>{id}</p> }));
const shown = () => screen.getAllByText(/^[abc]$/).map((el) => el.textContent);

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("раскладка переживает заход, на котором карточки не загрузились", () => {
  localStorage.setItem("grid", JSON.stringify(["c", "a", "b"]));
  render(<DashboardGrid storageKey="grid" cards={cards("a")} />);
  expect(shown()).toEqual(["a"]);
  cleanup();

  render(<DashboardGrid storageKey="grid" cards={cards("a", "b", "c")} />);
  expect(shown()).toEqual(["c", "a", "b"]);
});

it("новая карточка добавляется в конец сохранённого порядка", () => {
  localStorage.setItem("grid", JSON.stringify(["b", "a"]));
  render(<DashboardGrid storageKey="grid" cards={cards("a", "b", "c")} />);
  expect(shown()).toEqual(["b", "a", "c"]);
  expect(JSON.parse(localStorage.getItem("grid")!)).toEqual(["b", "a", "c"]);
});
