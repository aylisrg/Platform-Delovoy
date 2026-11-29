// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { updateUrlState, useUrlState } from "../use-url-state";
function State() {
  const query = useUrlState();
  return (
    <p>
      {query.get("tab") ?? "overview"}:{query.get("status") ?? "all"}
    </p>
  );
}
afterEach(() => {
  cleanup();
  history.replaceState(null, "", "/");
});
it("hydrates query values, preserves other keys and restores popstate", () => {
  history.replaceState(null, "", "/admin/rental?tab=offices&building=2#list");
  render(<State />);
  expect(screen.getByText("offices:all")).toBeTruthy();
  act(() => updateUrlState({ status: "AVAILABLE", page: null }));
  expect(location.search).toContain("building=2");
  expect(location.hash).toBe("#list");
  expect(screen.getByText("offices:AVAILABLE")).toBeTruthy();
  act(() => {
    history.replaceState(null, "", "/admin/rental?tab=contracts");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(screen.getByText("contracts:all")).toBeTruthy();
});
