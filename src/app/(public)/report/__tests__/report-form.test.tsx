// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import ReportForm from "../report-form";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("выбор офиса из уточнения сразу уходит на сервер", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({
      json: async () => ({
        success: false,
        error: {
          code: "OFFICE_AMBIGUOUS",
          details: { candidates: [{ id: "office-2", label: "301, корпус 2" }] },
        },
      }),
    })
    .mockResolvedValue({
      json: async () => ({ success: true, data: { publicId: "TASK-ABCDE", trackingUrl: "/track/x" } }),
    });
  vi.stubGlobal("fetch", fetchMock);

  const { container } = render(<ReportForm categories={[]} />);
  fireEvent.change(container.querySelector("textarea")!, {
    target: { value: "В офисе не работает свет" },
  });
  fireEvent.submit(container.querySelector("form")!);
  fireEvent.click(await screen.findByText("301, корпус 2"));

  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({
    officeId: "office-2",
    ambiguityResolution: "specific",
  });
  expect(await screen.findByText("Обращение принято")).toBeTruthy();
});
