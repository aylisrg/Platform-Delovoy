// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useModalFocus } from "../use-modal-focus";

function Modal({ open, onClose, tick = 0 }: { open: boolean; onClose: () => void; tick?: number }) {
  // Новый колбэк на каждый рендер — как у настоящих страниц.
  const ref = useModalFocus<HTMLDivElement>(open, () => onClose());
  return (
    <>
      <button>Открыть</button>
      {open && (
        <div ref={ref}>
          <button>Закрыть</button>
          <input aria-label="Поле" data-tick={tick} />
        </div>
      )}
    </>
  );
}

afterEach(cleanup);

describe("useModalFocus", () => {
  it("уводит фокус внутрь, держит Tab и возвращает фокус после закрытия", () => {
    const { rerender } = render(<Modal open={false} onClose={vi.fn()} />);
    const opener = screen.getByText("Открыть");
    opener.focus();

    rerender(<Modal open onClose={vi.fn()} />);
    const close = screen.getByText("Закрыть");
    const field = screen.getByLabelText("Поле");
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: "Tab" });
    expect(document.activeElement).toBe(close);

    rerender(<Modal open={false} onClose={vi.fn()} />);
    expect(document.activeElement).toBe(opener);
  });

  it("Escape закрывает, а перерисовка родителя не отбирает фокус у поля", () => {
    const onClose = vi.fn();
    const { rerender } = render(<Modal open onClose={onClose} />);
    const field = screen.getByLabelText("Поле");
    field.focus();
    rerender(<Modal open onClose={onClose} tick={1} />);
    expect(document.activeElement).toBe(field);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
