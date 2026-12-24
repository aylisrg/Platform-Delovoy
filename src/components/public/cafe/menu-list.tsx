"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { Dialog } from "@/components/ui/dialog";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { reachGoal } from "@/lib/metrika";
import { sendFunnelBeacon } from "@/lib/funnel-beacon";
import { ORDER_LIMITS, receiptEmailSchema } from "@/modules/cafe/validation";
import type { CafeMenuItem } from "@/modules/cafe/types";

type CartItem = {
  menuItem: CafeMenuItem;
  quantity: number;
};

type Props = {
  items: CafeMenuItem[];
  categories: string[];
  /** ЮKassa настроена: кнопка ведёт на онлайн-оплату. */
  paymentsEnabled: boolean;
  /** Фискализация включена: email для чека обязателен. */
  receiptsRequired: boolean;
  /** Почта залогиненного — поле приезжает заполненным. Гостю пустая строка. */
  defaultEmail: string;
};

/**
 * Корзина переживает redirect на ЮKassa и перезагрузку: в localStorage лежат
 * только id и количество, цены и названия всегда берутся из серверных props.
 */
const CART_STORAGE_KEY = "cafe-cart-v1";

type StoredCartItem = { menuItemId: string; quantity: number };

function readStoredCart(): StoredCartItem[] {
  try {
    const raw = localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (i): i is StoredCartItem =>
        typeof i?.menuItemId === "string" &&
        typeof i?.quantity === "number" &&
        Number.isInteger(i.quantity) &&
        i.quantity > 0,
    );
  } catch {
    return [];
  }
}

function writeStoredCart(cart: CartItem[]): void {
  try {
    if (cart.length === 0) {
      localStorage.removeItem(CART_STORAGE_KEY);
      return;
    }
    localStorage.setItem(
      CART_STORAGE_KEY,
      JSON.stringify(
        cart.map((c) => ({ menuItemId: c.menuItem.id, quantity: c.quantity })),
      ),
    );
  } catch {
    // приватный режим / переполненное хранилище — корзина живёт в памяти
  }
}

/**
 * Почта для чека переживает визиты: кафе — это одни и те же люди каждый день,
 * и повторный заказ не должен стоить ввода адреса.
 */
const EMAIL_STORAGE_KEY = "cafe-email-v1";

function readStoredEmail(): string {
  try {
    return localStorage.getItem(EMAIL_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeStoredEmail(email: string): void {
  try {
    localStorage.setItem(EMAIL_STORAGE_KEY, email);
  } catch {
    // приватный режим / переполненное хранилище — просто не запоминаем
  }
}

type SuccessInfo = {
  orderNumber: string;
  paid: boolean;
};

export function MenuList({
  items,
  categories,
  paymentsEnabled,
  receiptsRequired,
  defaultEmail,
}: Props) {
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [deliveryTo, setDeliveryTo] = useState("");
  const [comment, setComment] = useState("");
  const [showDelivery, setShowDelivery] = useState(false);
  const [email, setEmail] = useState(defaultEmail);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [isOrdering, setIsOrdering] = useState(false);
  const [message, setMessage] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [success, setSuccess] = useState<SuccessInfo | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [deliveryError, setDeliveryError] = useState("");
  const pending = useRef(false);
  const startGoalFired = useRef(false);
  const cartItemFunnelFired = useRef(false);
  const hydrated = useRef(false);

  // Гидратация корзины из localStorage: позиции, исчезнувшие из меню,
  // молча выбрасываются. Корзина переживает redirect на ЮKassa: при отменённой
  // оплате клиент возвращается и пробует снова, а при успешной страница
  // /payments/[id] сама очищает хранилище.
  useEffect(() => {
    const stored = readStoredCart();
    if (stored.length > 0) {
      const byId = new Map(items.map((i) => [i.id, i]));
      const restored: CartItem[] = [];
      for (const s of stored) {
        const menuItem = byId.get(s.menuItemId);
        if (menuItem)
          restored.push({ menuItem, quantity: Math.min(s.quantity, ORDER_LIMITS.quantity) });
      }
      if (restored.length > 0) setCart(restored);
    }
    // Почта профиля приоритетнее запомненной: залогиненный видит свою.
    if (!defaultEmail) {
      const storedEmail = readStoredEmail();
      if (storedEmail) setEmail(storedEmail);
    }
    hydrated.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!hydrated.current) return; // не затирать хранилище до гидратации
    writeStoredCart(cart);
  }, [cart]);

  useEffect(() => {
    const fromHash = () => {
      if (window.location.hash === "#cart") setCartOpen(true);
    };
    function fromLink(event: MouseEvent) {
      const target =
        event.target instanceof Element
          ? event.target.closest('a[href="#cart"], a[href="/cafe#cart"]')
          : null;
      if (target) {
        event.preventDefault();
        setCartOpen(true);
        window.history.replaceState(
          null,
          "",
          `${window.location.pathname}${window.location.search}#cart`,
        );
      }
    }
    fromHash();
    window.addEventListener("hashchange", fromHash);
    document.addEventListener("click", fromLink);
    return () => {
      window.removeEventListener("hashchange", fromHash);
      document.removeEventListener("click", fromLink);
    };
  }, []);
  function closeCart() {
    setCartOpen(false);
    if (window.location.hash === "#cart")
      window.history.replaceState(
        null,
        "",
        `${window.location.pathname}${window.location.search}`,
      );
  }
  function scrollToCart() {
    setCartOpen(true);
  }

  const filtered = items.filter(
    (item) =>
      (!activeCategory || item.category === activeCategory) &&
      `${item.name} ${item.description ?? ""}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );

  function addToCart(item: CafeMenuItem) {
    if (!startGoalFired.current) {
      startGoalFired.current = true;
      reachGoal("cafe_order_start");
    }
    if (!cartItemFunnelFired.current) {
      cartItemFunnelFired.current = true;
      // First-party воронка (US-1 эпика #583, ADR 2026-09-16) — раз за визит.
      sendFunnelBeacon("cafe", "cart_item_added");
    }
    setSuccess(null);
    setCart((prev) => {
      const existing = prev.find((c) => c.menuItem.id === item.id);
      if (existing) {
        return prev.map((c) =>
          c.menuItem.id === item.id
            ? { ...c, quantity: Math.min(ORDER_LIMITS.quantity, c.quantity + 1) }
            : c,
        );
      }
      return [...prev, { menuItem: item, quantity: 1 }];
    });
  }

  function removeFromCart(itemId: string) {
    setCart((prev) => {
      const existing = prev.find((c) => c.menuItem.id === itemId);
      if (existing && existing.quantity > 1) {
        return prev.map((c) =>
          c.menuItem.id === itemId ? { ...c, quantity: c.quantity - 1 } : c,
        );
      }
      return prev.filter((c) => c.menuItem.id !== itemId);
    });
  }

  const totalAmount = cart.reduce(
    (sum, c) => sum + Number(c.menuItem.price) * c.quantity,
    0,
  );

  async function submitOrder() {
    if (cart.length === 0 || pending.current) return;
    setDeliveryError("");
    if (showDelivery && !deliveryTo.trim()) {
      setDeliveryError("Укажите офис для доставки");
      document.getElementById("cafe-office")?.focus();
      return;
    }

    // Проверяем той же схемой, что и сервер: иначе опечатка доезжает до API,
    // а тот создаёт заказ и тут же отменяет его — мусорный CANCELLED в БД.
    const parsedEmail = receiptEmailSchema.safeParse(email.trim());
    if (paymentsEnabled && receiptsRequired && !parsedEmail.success) {
      setEmailError(
        email.trim()
          ? "Проверьте адрес почты"
          : "Укажите email — на него придёт чек",
      );
      return;
    }
    // Фискализация выключена — поля на экране нет, поэтому негодный сохранённый
    // адрес молча не отправляем вместо блокировки невидимой ошибкой.
    const customerEmail = parsedEmail.success ? parsedEmail.data : undefined;

    pending.current = true;
    setIsOrdering(true);
    setMessage(null);
    setEmailError(null);

    try {
      const res = await fetch("/api/cafe/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: cart.map((c) => ({
            menuItemId: c.menuItem.id,
            quantity: c.quantity,
          })),
          deliveryTo: showDelivery ? deliveryTo.trim() : undefined,
          comment: comment || undefined,
          ...(customerEmail && { customerEmail }),
        }),
      });

      const data = await res.json();

      if (data.success) {
        reachGoal("cafe_order_submit");
        if (customerEmail) writeStoredEmail(customerEmail);

        const confirmationUrl: string | undefined =
          data.data?.payment?.confirmationUrl;
        if (confirmationUrl) {
          // ЮKassa hosted-страница: СБП или карта — выбор там. Корзину в
          // localStorage НЕ чистим: отменённая оплата = повтор в два тапа.
          window.location.href = confirmationUrl;
          return;
        }

        // Оплата на кассе (ЮKassa не настроена или временно недоступна).
        const orderNumber: string = String(data.data?.id ?? "")
          .slice(-6)
          .toUpperCase();
        setCart([]);
        setDeliveryTo("");
        setComment("");
        setShowDelivery(false);
        setSuccess({ orderNumber, paid: false });
      } else {
        const code = data.error?.code;
        if (code === "PAYMENT_CONTACT_REQUIRED") {
          setEmailError("Укажите email — на него придёт чек");
        }
        if (code === "ITEM_NOT_FOUND") {
          setMessage({
            type: "error",
            text: "Часть позиций стала недоступна — обновите страницу и соберите корзину заново",
          });
        } else if (res.status === 429) {
          setMessage({
            type: "error",
            text: "Слишком много запросов. Подождите минуту.",
          });
        } else {
          setMessage({
            type: "error",
            text: data.error?.message ?? "Ошибка при создании заказа",
          });
        }
      }
    } catch {
      setMessage({ type: "error", text: "Ошибка сети" });
    } finally {
      pending.current = false;
      setIsOrdering(false);
    }
  }

  const totalItems = cart.reduce((sum, c) => sum + c.quantity, 0);

  return (
    <>
      {/* Mobile sticky cart bar */}
      {cart.length > 0 && (
        <div className="fixed bottom-0 inset-x-0 z-40 lg:hidden bg-white border-t border-zinc-200 shadow-[0_-4px_12px_rgba(0,0,0,0.08)] px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="max-w-6xl mx-auto flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold text-zinc-900">
                {totalAmount} ₽
              </p>
              <p className="text-xs text-zinc-500">{totalItems} позиц.</p>
            </div>
            <Button size="sm" onClick={scrollToCart}>
              {paymentsEnabled ? "К оплате →" : "Перейти к заказу →"}
            </Button>
          </div>
        </div>
      )}
      <div className="pb-24 lg:pb-0">
        {/* Menu */}
        <div>
          <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
            <label className="grid min-w-0 flex-1 gap-2 text-sm font-medium">
              Поиск в меню
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Название блюда или напитка"
                className="min-h-11 w-full rounded-xl border border-zinc-300 px-4 text-base"
              />
            </label>
            <button
              id="cart"
              type="button"
              onClick={scrollToCart}
              className="min-h-11 rounded-xl bg-blue-600 px-5 text-sm font-medium text-white"
            >
              Корзина · {totalItems} · {totalAmount} ₽
            </button>
          </div>
          {/* Category filter */}
          <div className="flex flex-wrap gap-2 mb-6">
            <button
              aria-pressed={!activeCategory}
              onClick={() => setActiveCategory(null)}
              className={`px-4 py-2.5 rounded-full text-sm font-medium transition-colors min-h-[44px] ${
                !activeCategory
                  ? "bg-blue-600 text-white"
                  : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200"
              }`}
            >
              Все
            </button>
            {categories.map((cat) => (
              <button
                key={cat}
                aria-pressed={activeCategory === cat}
                onClick={() => setActiveCategory(cat)}
                className={`px-4 py-2.5 rounded-full text-sm font-medium transition-colors min-h-[44px] ${
                  activeCategory === cat
                    ? "bg-blue-600 text-white"
                    : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200"
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          {filtered.length === 0 && (
            <p role="status" className="mb-6 text-zinc-600">
              Ничего не найдено. Измените поиск или выберите другую категорию.
            </p>
          )}
          {/* Items */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((item) => (
              <Card key={item.id} className="overflow-hidden">
                {item.imageUrl && (
                  <div className="relative aspect-[16/9] bg-zinc-100">
                    <Image
                      src={item.imageUrl}
                      alt={item.name}
                      fill
                      sizes="(max-width: 640px) 100vw, 33vw"
                      className="object-cover"
                      // Чужие адреса оптимизатор не пропустит (remotePatterns).
                      unoptimized={!item.imageUrl.startsWith("/")}
                    />
                  </div>
                )}
                <CardContent>
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-lg font-semibold text-zinc-900">
                      {item.name}
                    </h3>
                    <Badge variant="info">{item.category}</Badge>
                  </div>
                  {item.description && (
                    <p className="mt-1 text-sm text-zinc-500">
                      {item.description}
                    </p>
                  )}
                  <div className="mt-3 flex items-center justify-between">
                    <span className="font-medium text-zinc-900">
                      {Number(item.price)} ₽
                    </span>
                    {cart.some((entry) => entry.menuItem.id === item.id) ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          aria-label={`Уменьшить количество: ${item.name}`}
                          onClick={() => removeFromCart(item.id)}
                          className="h-11 w-11 rounded-lg bg-zinc-100"
                        >
                          −
                        </button>
                        <span
                          aria-live="polite"
                          className="min-w-5 text-center font-medium"
                        >
                          {
                            cart.find((entry) => entry.menuItem.id === item.id)
                              ?.quantity
                          }
                        </span>
                        <button
                          type="button"
                          aria-label={`Увеличить количество: ${item.name}`}
                          disabled={
                            cart.find((entry) => entry.menuItem.id === item.id)
                              ?.quantity === ORDER_LIMITS.quantity
                          }
                          onClick={() => addToCart(item)}
                          className="h-11 w-11 rounded-lg bg-zinc-100 disabled:opacity-40"
                        >
                          +
                        </button>
                      </div>
                    ) : (
                      <Button
                        className="min-h-11"
                        size="sm"
                        aria-label={`В корзину: ${item.name}`}
                        onClick={() => addToCart(item)}
                      >
                        В корзину
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>

        {/* Cart */}
        {cartOpen && (
          <Dialog title="Корзина" busy={isOrdering} onClose={closeCart} wide>
            <fieldset disabled={isOrdering} className="min-w-0">
              {success && (
                <div className="mb-4 rounded-xl border border-green-200 bg-green-50 p-4 text-center">
                  <p className="text-sm text-green-700">Заказ создан!</p>
                  <p className="mt-1 text-3xl font-bold tracking-widest text-green-800">
                    {success.orderNumber}
                  </p>
                  <p className="mt-2 text-sm text-green-700">
                    Назовите номер на кассе и оплатите там.
                  </p>
                </div>
              )}

              {cart.length === 0 ? (
                !success && (
                  <p className="text-sm text-zinc-600">Корзина пуста</p>
                )
              ) : (
                <>
                  <div className="space-y-3">
                    {cart.map((c) => (
                      <div
                        key={c.menuItem.id}
                        className="flex flex-wrap items-center justify-between gap-3 text-sm"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-zinc-900">{c.menuItem.name}</p>
                          <p className="text-zinc-500">
                            {Number(c.menuItem.price)} ₽ × {c.quantity}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            aria-label={`Уменьшить количество: ${c.menuItem.name}`}
                            onClick={() => removeFromCart(c.menuItem.id)}
                            className="w-11 h-11 rounded bg-zinc-100 text-zinc-600 hover:bg-zinc-200 text-sm flex items-center justify-center"
                          >
                            −
                          </button>
                          <span className="text-zinc-900 w-5 text-center">
                            {c.quantity}
                          </span>
                          <button
                            aria-label={`Увеличить количество: ${c.menuItem.name}`}
                            disabled={c.quantity >= ORDER_LIMITS.quantity}
                            onClick={() => addToCart(c.menuItem)}
                            className="w-11 h-11 rounded bg-zinc-100 text-zinc-600 hover:bg-zinc-200 text-sm flex items-center justify-center"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="mt-4 pt-4 border-t border-zinc-100">
                    <div className="flex justify-between font-semibold text-zinc-900">
                      <span>Итого</span>
                      <span>{totalAmount} ₽</span>
                    </div>
                  </div>

                  <div className="mt-4 space-y-3">
                    {paymentsEnabled && receiptsRequired && (
                      <div>
                        <label
                          htmlFor="cafe-email"
                          className="mb-1 block text-sm font-medium"
                        >
                          Email для чека
                        </label>
                        <input
                          id="cafe-email"
                          aria-invalid={Boolean(emailError)}
                          aria-describedby="cafe-email-help"
                          type="email"
                          inputMode="email"
                          autoComplete="email"
                          autoCapitalize="off"
                          spellCheck={false}
                          placeholder="Email для чека"
                          value={email}
                          onChange={(e) => {
                            setEmail(e.target.value);
                            setEmailError(null);
                          }}
                          className={`w-full rounded-lg border px-3 py-2 text-base focus:outline-none focus:ring-2 ${
                            emailError
                              ? "border-red-400 focus:ring-red-500"
                              : "border-zinc-300 focus:ring-blue-500"
                          }`}
                        />
                        <p
                          id="cafe-email-help"
                          className={`mt-1 text-xs ${
                            emailError ? "text-red-600" : "text-zinc-600"
                          }`}
                        >
                          {emailError ??
                            "Сюда придёт электронный чек об оплате"}
                        </p>
                      </div>
                    )}

                    <fieldset className="space-y-2">
                      <legend className="text-sm font-medium">
                        Как получить заказ
                      </legend>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {[
                          { value: false, label: "Самовывоз из кафе" },
                          { value: true, label: "Доставка в офис" },
                        ].map((option) => (
                          <label
                            key={option.label}
                            className={`flex min-h-12 items-center gap-2 rounded-xl border p-3 text-sm ${showDelivery === option.value ? "border-blue-600 bg-blue-50" : "border-zinc-200"}`}
                          >
                            <input
                              type="radio"
                              name="cafe-delivery"
                              checked={showDelivery === option.value}
                              onChange={() => {
                                setShowDelivery(option.value);
                                setDeliveryError("");
                              }}
                            />
                            {option.label}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                    {showDelivery && (
                      <label
                        className="grid gap-1 text-sm font-medium"
                        htmlFor="cafe-office"
                      >
                        Корпус и номер офиса
                        <input
                          id="cafe-office"
                          type="text"
                          autoComplete="off"
                          maxLength={ORDER_LIMITS.deliveryTo}
                          placeholder="Например, корпус 2, офис 201"
                          value={deliveryTo}
                          aria-invalid={Boolean(deliveryError)}
                          aria-describedby="cafe-delivery-error"
                          onChange={(e) => {
                            setDeliveryTo(e.target.value);
                            setDeliveryError("");
                          }}
                          className="min-h-11 w-full rounded-lg border border-zinc-300 px-3 text-base"
                        />
                      </label>
                    )}
                    {deliveryError && (
                      <p
                        id="cafe-delivery-error"
                        role="alert"
                        className="text-sm text-red-700"
                      >
                        {deliveryError}
                      </p>
                    )}
                    <label className="grid gap-1 text-sm font-medium">
                      Комментарий (необязательно)
                      <textarea
                        rows={2}
                        maxLength={ORDER_LIMITS.comment}
                        value={comment}
                        onChange={(e) => setComment(e.target.value)}
                        className="w-full rounded-lg border border-zinc-300 p-3 text-base"
                      />
                    </label>

                    <Button
                      className="w-full"
                      onClick={submitOrder}
                      disabled={isOrdering}
                    >
                      {isOrdering
                        ? "Оформление..."
                        : paymentsEnabled
                          ? `Оплатить ${totalAmount} ₽ — СБП или карта`
                          : "Оформить заказ"}
                    </Button>
                    {paymentsEnabled && (
                      <p className="text-center text-xs text-zinc-600">
                        Оплата на защищённой странице ЮKassa
                      </p>
                    )}
                  </div>
                </>
              )}

              {message && (
                <p
                  role="alert"
                  className={`mt-3 text-sm ${
                    message.type === "success"
                      ? "text-green-600"
                      : "text-red-600"
                  }`}
                >
                  {message.text}
                </p>
              )}
            </fieldset>
          </Dialog>
        )}
      </div>
    </>
  );
}
