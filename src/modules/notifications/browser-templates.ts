/**
 * Browser notification templates for admin events.
 * Returns { title, body } for the Browser Notification API.
 */

import { formatRub, formatSlot, humanizeDates, pluralDays } from "./text-format";

type TemplateData = Record<string, unknown>;
type BrowserTemplate = { title: string; body: string };
type BrowserTemplateFn = (d: TemplateData) => BrowserTemplate;

const bookingBody = (d: TemplateData) => `${d.resourceName} · ${formatSlot(d)}`;

/** Заголовок новой брони говорит, нужно ли что-то делать (см. templates.ts). */
function bookingCreated(park: string): BrowserTemplateFn {
  return (d) => ({
    title:
      d.paymentFlow === "link"
        ? `${park}: новая бронь — ждёт оплаты`
        : `${park}: новая бронь — нужно подтвердить`,
    body: bookingBody(d),
  });
}

function bookingCancelled(park: string): BrowserTemplateFn {
  return (d) => ({ title: `${park}: бронь отменена`, body: bookingBody(d) });
}

const contractExpiring = (title: string): BrowserTemplateFn => (d) => ({
  title,
  body: `${d.tenantName}, офис ${d.officeNumber}${Number.isFinite(Number(d.daysLeft)) ? ` — через ${pluralDays(Number(d.daysLeft))}` : ""}`,
});

const rentalInquiry = (title: string): BrowserTemplateFn => (d) => ({
  title,
  body: `${d.name}, ${d.phone}${d.officeNumber ? ` — офис ${d.officeNumber}` : ""}`,
});

const templates: Record<string, Record<string, BrowserTemplateFn>> = {
  gazebos: {
    "booking.created": bookingCreated("Барбекю Парк"),
    "booking.cancelled": bookingCancelled("Барбекю Парк"),
    // Бронь с сайта до оплаты персоналу не показывается (staffAudience) —
    // колокольчик узнаёт о ней из оплаты. Других платежей у беседок нет.
    "payment.succeeded": (d) => ({
      title: "Барбекю Парк: бронь оплачена",
      body: `${humanizeDates(d.description)} · ${d.amount} ₽`,
    }),
  },
  "ps-park": {
    "booking.created": bookingCreated("Плей Парк"),
    "booking.cancelled": bookingCancelled("Плей Парк"),
    "payment.succeeded": (d) => ({
      title: d.paymentPurpose === "reservation" ? "Плей Парк: бронь оплачена" : "Плей Парк: онлайн-оплата сессии",
      body: `${humanizeDates(d.description)} · ${d.amount} ₽`,
    }),
  },
  cafe: {
    "order.placed": (d) => ({
      title: "Кафе: новый заказ",
      body: `Заказ #${d.orderNumber} · ${formatRub(d.totalAmount)} ₽ · ${d.deliveryTo ? `в офис ${d.deliveryTo}` : "самовывоз"}`,
    }),
    "order.cancelled": (d) => ({
      title: "Кафе: заказ отменён",
      body: `Заказ #${d.orderNumber} · ${formatRub(d.totalAmount)} ₽`,
    }),
  },
  rental: {
    "contract.expiring": contractExpiring("Договор аренды заканчивается"),
    "inquiry.created": rentalInquiry("Новая заявка на аренду офиса"),
  },
  nedelovoy: {
    "contract.expiring": contractExpiring("НеДеловой: договор аренды заканчивается"),
    "inquiry.created": rentalInquiry("НеДеловой: новая заявка на аренду офиса"),
  },
  // Заявка с сайта приходит со своим slug — это отдельный чат, а не раздел.
  "rental-inquiry": {
    "inquiry.created": rentalInquiry("Новая заявка на аренду офиса"),
  },
};

/**
 * Get browser notification title/body for an admin event.
 */
export function renderBrowserNotification(
  moduleSlug: string,
  eventType: string,
  data: TemplateData
): BrowserTemplate | null {
  const template = templates[moduleSlug]?.[eventType];
  if (!template) return null;
  return template(data);
}
