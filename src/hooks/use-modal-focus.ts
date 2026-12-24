import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Клавиатура модального окна: фокус уходит внутрь, Tab не выпускает его
 * наружу, Escape закрывает, а после закрытия фокус возвращается туда, откуда
 * окно открыли. Ref вешается на контейнер окна.
 */
export function useModalFocus<T extends HTMLElement>(
  open: boolean,
  onClose: () => void,
): RefObject<T | null> {
  const containerRef = useRef<T | null>(null);
  // Колбэк обычно создаётся на каждый рендер родителя. Будь он зависимостью
  // эффекта, любое обновление страницы отбирало бы фокус у поля ввода.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusable = () =>
      Array.from(containerRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);

    if (!containerRef.current?.contains(document.activeElement)) focusable()[0]?.focus();

    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusable();
      if (items.length === 0) return;
      const active = document.activeElement;
      const inside = containerRef.current?.contains(active) ?? false;
      const edge = event.shiftKey ? items[0] : items[items.length - 1];
      if (inside && active !== edge) return;
      event.preventDefault();
      (event.shiftKey ? items[items.length - 1] : items[0]).focus();
    };

    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("keydown", handleKey);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [open]);

  return containerRef;
}
