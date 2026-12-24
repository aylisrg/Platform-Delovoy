/**
 * HTML email templates for transactional notifications.
 * All styles are inline (email-client compatible).
 * Uses emailLayout() wrapper for consistent header/footer.
 */

import { formatEventDate, formatOldSlot } from "./text-format";
import { getPublicContact } from "@/lib/public-contacts";

type TemplateData = Record<string, unknown>;

// ─── Layout ───────────────────────────────────────────────────────────────────

function emailLayout(
  content: string,
  options?: { accentColor?: string; title?: string; moduleSlug?: string }
): string {
  const phone = getPublicContact(options?.moduleSlug ?? "rental");
  const accent = options?.accentColor || "#0071e3";
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://delovoy-park.ru";

  return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${options?.title || "Деловой Парк"}</title>
</head>
<body style="margin:0;padding:0;background:#f5f5f7;font-family:Arial,Helvetica,sans-serif;-webkit-font-smoothing:antialiased;">
  <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f5f5f7;padding:32px 16px;">
    <tr><td align="center">
      <table width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,0.08);">

        <!-- Header -->
        <tr>
          <td style="padding:24px 32px 20px;border-bottom:1px solid #e5e5e5;">
            <table width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td>
                  <span style="font-size:17px;font-weight:700;color:#1d1d1f;letter-spacing:-0.3px;">Деловой Парк</span>
                </td>
                <td align="right">
                  <span style="font-size:12px;color:#86868b;">Селятино, МО</span>
                </td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- Content -->
        <tr>
          <td style="padding:32px;">
            ${content}
          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="padding:20px 32px;border-top:1px solid #e5e5e5;background:#fafafa;">
            <p style="margin:0;font-size:12px;color:#aeaeb2;line-height:1.6;">
              Бизнес-парк «Деловой», Селятино, Московская область<br>
              <a href="${appUrl}" style="color:${accent};text-decoration:none;">${appUrl.replace("https://", "")}</a>
              &nbsp;·&nbsp;
              <a href="tel:${phone.phone}" style="color:${accent};text-decoration:none;">${phone.displayPhone}</a>
            </p>
            <p style="margin:8px 0 0;font-size:11px;color:#c7c7cc;">
              Вы получили это письмо, так как совершили действие на платформе Деловой Парк.
            </p>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

// ─── Helper: button ────────────────────────────────────────────────────────────

function primaryButton(text: string, href: string, accent: string): string {
  return `<a href="${href}" style="display:inline-block;background:${accent};color:#ffffff;font-size:14px;font-weight:600;text-decoration:none;padding:12px 24px;border-radius:20px;margin-top:20px;">${text}</a>`;
}

// ─── Helper: info row ─────────────────────────────────────────────────────────

function infoRow(label: string, value: string): string {
  return `<tr>
    <td style="padding:6px 0;font-size:13px;color:#86868b;width:110px;">${label}</td>
    <td style="padding:6px 0;font-size:13px;color:#1d1d1f;font-weight:500;">${value}</td>
  </tr>`;
}

// ─── Booking: Created ─────────────────────────────────────────────────────────

/**
 * Что ждёт клиента после создания брони — зависит от `paymentFlow`
 * (см. templates.ts clientBookingCreated): оплата на сайте, оплата по ссылке
 * со страницы брони или подтверждение администратором.
 */
function bookingCreatedCopy(data: TemplateData): { heading: string; lead: string; next: string } {
  if (data.paymentFlow === "online") {
    return {
      heading: "Бронь создана — осталось оплатить",
      lead: "Время за вами, пока идёт оплата.",
      next: "Оплатите бронь в течение часа: после оплаты она подтвердится автоматически и мы пришлём письмо. Если не оплатить, бронь отменится и время освободится.",
    };
  }
  if (data.paymentFlow === "link") {
    return {
      heading: "Бронь создана, но ещё не оплачена",
      lead: "Время за вами, осталось оплатить.",
      next: "Оплатить можно по ссылке, которую вы получили при бронировании, — после оплаты бронь подтвердится автоматически.",
    };
  }
  return {
    heading: "Заявка на бронь принята",
    lead: "Мы получили вашу заявку.",
    next: "Администратор проверит время и подтвердит бронь — мы пришлём письмо.",
  };
}

export function bookingCreatedHtml(data: TemplateData): string {
  const phone = getPublicContact(String(data.moduleSlug ?? "rental"));
  const accent = moduleAccent(String(data.moduleSlug || ""));
  const copy = bookingCreatedCopy(data);
  const content = `
    <h2 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#1d1d1f;letter-spacing:-0.4px;">
      ${copy.heading}
    </h2>
    <p style="margin:0 0 24px;font-size:14px;color:#86868b;line-height:1.6;">
      ${copy.lead}
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f5f5f7;border-radius:12px;padding:16px 20px;">
      <tbody>
        ${infoRow("Объект", String(data.resourceName || ""))}
        ${infoRow("Дата", String(data.date || ""))}
        ${infoRow("Время", `${data.startTime} — ${data.endTime}`)}
      </tbody>
    </table>
    <p style="margin:20px 0 0;font-size:13px;color:#86868b;line-height:1.6;">
      ${copy.next} Вопросы — по телефону <a href="tel:${phone.phone}" style="color:${accent};">${phone.displayPhone}</a>.
    </p>
  `;
  return emailLayout(content, { moduleSlug: String(data.moduleSlug ?? "rental"), accentColor: accent, title: copy.heading });
}

export function bookingCreatedText(data: TemplateData): string {
  const phone = getPublicContact(String(data.moduleSlug ?? "rental"));
  const copy = bookingCreatedCopy(data);
  return `${copy.heading}\n\n${data.resourceName}\nДата: ${data.date}\nВремя: ${data.startTime} — ${data.endTime}\n\n${copy.next}\nВопросы: ${phone.displayPhone}.`;
}

// ─── Booking: Confirmed ───────────────────────────────────────────────────────

export function bookingConfirmationHtml(data: TemplateData): string {
  const phone = getPublicContact(String(data.moduleSlug ?? "rental"));
  const accent = moduleAccent(String(data.moduleSlug || ""));
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://delovoy-park.ru";
  const content = `
    <h2 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#1d1d1f;letter-spacing:-0.4px;">
      Бронирование подтверждено!
    </h2>
    <p style="margin:0 0 24px;font-size:14px;color:#86868b;line-height:1.6;">
      Ваше место забронировано. Ждём вас!
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f5f5f7;border-radius:12px;padding:16px 20px;">
      <tbody>
        ${infoRow("Объект", String(data.resourceName || ""))}
        ${infoRow("Дата", String(data.date || ""))}
        ${infoRow("Время", `${data.startTime} — ${data.endTime}`)}
      </tbody>
    </table>
    ${primaryButton("Посмотреть бронирование", `${appUrl}/dashboard`, accent)}
    <p style="margin:20px 0 0;font-size:13px;color:#86868b;line-height:1.6;">
      Если у вас возникнут вопросы, позвоните нам: <a href="tel:${phone.phone}" style="color:${accent};">${phone.displayPhone}</a>
    </p>
  `;
  return emailLayout(content, { moduleSlug: String(data.moduleSlug ?? "rental"), accentColor: accent, title: "Бронирование подтверждено" });
}

export function bookingConfirmationText(data: TemplateData): string {
  return `Бронирование подтверждено!\n\n${data.resourceName}\nДата: ${data.date}\nВремя: ${data.startTime} — ${data.endTime}`;
}

// ─── Booking: оплачено (подтверждение бронирования, ТЗ §7) ───────────────────

export type BookingReceiptData = {
  moduleSlug?: "gazebos" | "ps-park";
  bookingNumber: string;
  resourceName: string;
  date: string;
  startTime: string;
  endTime: string;
  lines: { label: string; amount: number }[];
  total: number;
  /** Номер и slug редакции оферты, на условиях которой заключён договор. */
  offerNumber: number;
  offerSlug: string;
  /** Краткие условия отмены — те же строки, что на экране оплаты. */
  cancellationTitle: string;
  cancellationLines: string[];
  /** Персональная ссылка на управление бронью; null — самообслуживание не настроено. */
  manageUrl: string | null;
};

const PARK_ADDRESS = "Московская обл., Наро-Фоминский г. о., рп Селятино, ул. Промышленная, вл. 1";
const PARK_MAP_URL = "https://yandex.ru/maps/?text=Селятино%20Промышленная%20вл.1";

function escapeEmailHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function money(amount: number): string {
  return `${amount.toLocaleString("ru-RU")} ₽`;
}

function bookingReceiptDetails(data: BookingReceiptData) {
  const moduleSlug = data.moduleSlug ?? "gazebos";
  const playPark = moduleSlug === "ps-park";
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://delovoy-park.ru";
  const offerUrl = `${appUrl}${playPark ? "/ps-park/oferta/" : "/oferta/v/"}${encodeURIComponent(data.offerSlug)}`;
  return {
    moduleSlug,
    phone: getPublicContact(moduleSlug),
    resourceLabel: playPark ? "Игровой стол" : "Беседка",
    confirmation: playPark ? "Договор заключён, игровой стол за вами. Ждём вас!" : "Договор заключён, беседка за вами. Ждём вас!",
    contactAction: playPark ? "Для переноса или вопросов по оплате свяжитесь с администратором" : "Отменить или перенести бронь можно по телефону",
    offerUrl,
    termsUrl: playPark ? offerUrl : `${offerUrl}#p-7`,
    termsLabel: playPark ? "разделах 3 и 4 оферты" : "п. 7 оферты",
  };
}

/**
 * Подтверждение бронирования после успешной оплаты.
 *
 * Ссылка на оферту ведёт на КОНКРЕТНУЮ редакцию (`/oferta/v/vN`), а не на
 * `/oferta`: через год действующая редакция будет другой, а договор заключён
 * на условиях этой (п. 13.3 оферты, ТЗ §7).
 */
export function bookingReceiptHtml(data: BookingReceiptData): string {
  const { moduleSlug, phone, resourceLabel, confirmation, contactAction, offerUrl, termsUrl, termsLabel } = bookingReceiptDetails(data);
  const accent = moduleAccent(moduleSlug);

  const itemRows = data.lines
    .map(
      (line) => `<tr>
        <td style="padding:6px 0;font-size:13px;color:#1d1d1f;">${escapeEmailHtml(line.label)}</td>
        <td style="padding:6px 0;font-size:13px;color:#1d1d1f;font-weight:500;text-align:right;white-space:nowrap;">${money(line.amount)}</td>
      </tr>`
    )
    .join("");

  const cancellation = data.cancellationLines
    .map(
      (line) =>
        `<p style="margin:0 0 6px;font-size:13px;color:#1d1d1f;line-height:1.6;">${escapeEmailHtml(line)}</p>`
    )
    .join("");

  const content = `
    <h2 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#1d1d1f;letter-spacing:-0.4px;">
      Бронирование ${escapeEmailHtml(data.bookingNumber)} оплачено
    </h2>
    <p style="margin:0 0 24px;font-size:14px;color:#86868b;line-height:1.6;">
      ${confirmation}
    </p>

    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f5f5f7;border-radius:12px;padding:16px 20px;">
      <tbody>
        ${infoRow("Номер брони", escapeEmailHtml(data.bookingNumber))}
        ${infoRow(resourceLabel, escapeEmailHtml(data.resourceName))}
        ${infoRow("Дата", escapeEmailHtml(data.date))}
        ${infoRow("Время", `${escapeEmailHtml(data.startTime)} — ${escapeEmailHtml(data.endTime)}`)}
      </tbody>
    </table>

    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;margin-top:16px;">
      <tbody>
        ${itemRows}
        <tr>
          <td style="padding:10px 0 0;border-top:1px solid #e5e5e5;font-size:14px;color:#1d1d1f;font-weight:700;">Итого</td>
          <td style="padding:10px 0 0;border-top:1px solid #e5e5e5;font-size:14px;color:#1d1d1f;font-weight:700;text-align:right;">${money(data.total)}</td>
        </tr>
      </tbody>
    </table>

    ${
      data.manageUrl
        ? `${primaryButton("Управлять бронированием", data.manageUrl, accent)}
    <p style="margin:8px 0 0;font-size:12px;color:#86868b;line-height:1.6;">
      По этой ссылке можно перенести или отменить бронь без звонка оператору.
    </p>`
        : `<p style="margin:20px 0 0;font-size:13px;color:#86868b;line-height:1.6;">
      ${contactAction} <a href="tel:${phone.phone}" style="color:${accent};">${phone.displayPhone}</a>.
    </p>`
    }

    <div style="margin-top:24px;padding:16px 20px;background:#fffbeb;border:1px solid #fde68a;border-radius:12px;">
      <p style="margin:0 0 8px;font-size:14px;font-weight:700;color:#1d1d1f;">${escapeEmailHtml(data.cancellationTitle)}</p>
      ${cancellation}
      <p style="margin:8px 0 0;font-size:13px;color:#1d1d1f;line-height:1.6;">
        Подробно — в <a href="${termsUrl}" style="color:${accent};">${termsLabel}</a>.
      </p>
    </div>

    <p style="margin:20px 0 0;font-size:13px;color:#86868b;line-height:1.6;">
      Договор заключён на условиях
      <a href="${offerUrl}" style="color:${accent};">редакции № ${data.offerNumber} публичной оферты</a>.
      Кассовый чек придёт отдельным письмом не позднее следующего рабочего дня.
    </p>

    <p style="margin:16px 0 0;font-size:13px;color:#86868b;line-height:1.6;">
      ${escapeEmailHtml(PARK_ADDRESS)}<br>
      <a href="${PARK_MAP_URL}" style="color:${accent};">Посмотреть на карте</a>
      &nbsp;·&nbsp;
      <a href="tel:${phone.phone}" style="color:${accent};">${phone.displayPhone}</a>
    </p>
  `;

  return emailLayout(content, {
    moduleSlug,
    accentColor: accent,
    title: `Бронирование ${data.bookingNumber} оплачено`,
  });
}

export function bookingReceiptText(data: BookingReceiptData): string {
  const { phone, resourceLabel, contactAction, offerUrl, termsUrl } = bookingReceiptDetails(data);
  const lines = data.lines.map((l) => `  ${l.label} — ${money(l.amount)}`).join("\n");

  return [
    `Бронирование ${data.bookingNumber} оплачено`,
    "",
    `${resourceLabel}: ${data.resourceName}`,
    `Дата: ${data.date}`,
    `Время: ${data.startTime} — ${data.endTime}`,
    "",
    lines,
    `  Итого — ${money(data.total)}`,
    "",
    data.cancellationTitle,
    ...data.cancellationLines,
    `Подробно — ${termsUrl}`,
    "",
    data.manageUrl
      ? `Управление бронированием: ${data.manageUrl}`
      : `${contactAction} ${phone.displayPhone}`,
    `Договор заключён на условиях редакции № ${data.offerNumber} публичной оферты: ${offerUrl}`,
    "",
    PARK_ADDRESS,
    `Телефон: ${phone.displayPhone}`,
  ].join("\n");
}

// ─── Booking: Cancelled ───────────────────────────────────────────────────────

export function bookingCancellationHtml(data: TemplateData): string {
  const phone = getPublicContact(String(data.moduleSlug ?? "rental"));
  const accent = moduleAccent(String(data.moduleSlug || ""));
  const content = `
    <h2 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#1d1d1f;letter-spacing:-0.4px;">
      Бронирование отменено
    </h2>
    <p style="margin:0 0 24px;font-size:14px;color:#86868b;line-height:1.6;">
      Ваше бронирование было отменено.
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f5f5f7;border-radius:12px;padding:16px 20px;">
      <tbody>
        ${infoRow("Объект", String(data.resourceName || ""))}
        ${infoRow("Дата", String(data.date || ""))}
        ${infoRow("Время", `${data.startTime} — ${data.endTime}`)}
        ${data.cancelReason ? infoRow("Причина", String(data.cancelReason)) : ""}
      </tbody>
    </table>
    <p style="margin:20px 0 0;font-size:13px;color:#86868b;line-height:1.6;">
      Хотите забронировать другое время? Позвоните нам: <a href="tel:${phone.phone}" style="color:${accent};">${phone.displayPhone}</a>
    </p>
  `;
  return emailLayout(content, { moduleSlug: String(data.moduleSlug ?? "rental"), accentColor: accent, title: "Бронирование отменено" });
}

export function bookingCancellationText(data: TemplateData): string {
  return `Бронирование отменено.\n\n${data.resourceName}\nДата: ${data.date}\nВремя: ${data.startTime} — ${data.endTime}${data.cancelReason ? `\nПричина: ${data.cancelReason}` : ""}`;
}

// ─── Booking: Reminder ────────────────────────────────────────────────────────

export function bookingReminderHtml(data: TemplateData): string {
  const accent = moduleAccent(String(data.moduleSlug || ""));
  const content = `
    <h2 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#1d1d1f;letter-spacing:-0.4px;">
      Напоминание о бронировании
    </h2>
    <p style="margin:0 0 24px;font-size:14px;color:#86868b;line-height:1.6;">
      Через 1 час начинается ваше бронирование. Не забудьте!
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f5f5f7;border-radius:12px;padding:16px 20px;">
      <tbody>
        ${infoRow("Объект", String(data.resourceName || ""))}
        ${infoRow("Время", String(data.startTime || ""))}
      </tbody>
    </table>
    <p style="margin:20px 0 0;font-size:13px;color:#86868b;line-height:1.6;">
      Адрес: ${escapeEmailHtml(PARK_ADDRESS)}
    </p>
  `;
  return emailLayout(content, { moduleSlug: String(data.moduleSlug ?? "rental"), accentColor: accent, title: "Напоминание о бронировании" });
}

export function bookingReminderText(data: TemplateData): string {
  return `Напоминание: через 1 час начинается ваше бронирование.\n\n${data.resourceName}\nВремя: ${data.startTime}`;
}

// ─── Booking: Ending soon (предложение продлить) ───────────────────────────────

export function bookingEndingSoonHtml(data: TemplateData): string {
  const phone = getPublicContact(String(data.moduleSlug ?? "rental"));
  const accent = moduleAccent(String(data.moduleSlug || ""));
  const content = `
    <h2 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#1d1d1f;letter-spacing:-0.4px;">
      Ваша бронь скоро заканчивается
    </h2>
    <p style="margin:0 0 24px;font-size:14px;color:#86868b;line-height:1.6;">
      ${data.moduleSlug === "ps-park" ? "Игровая сессия скоро заканчивается. Хотите продолжить игру?" : "Через 1 час завершается ваше бронирование. Хотите продлить отдых?"}
    </p>
    <table cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#f5f5f7;border-radius:12px;padding:16px 20px;">
      <tbody>
        ${infoRow("Объект", escapeEmailHtml(String(data.resourceName || "")))}
        ${infoRow("Дата", String(data.date || ""))}
        ${infoRow("Окончание", String(data.endTime || ""))}
      </tbody>
    </table>
    <p style="margin:20px 0 0;font-size:13px;color:#86868b;line-height:1.6;">
      Чтобы продлить, позвоните нам: <a href="tel:${phone.phone}" style="color:${accent};">${phone.displayPhone}</a>
    </p>
  `;
  return emailLayout(content, { moduleSlug: String(data.moduleSlug ?? "rental"), accentColor: accent, title: "Продлить бронирование?" });
}

export function bookingEndingSoonText(data: TemplateData): string {
  const phone = getPublicContact(String(data.moduleSlug ?? "rental"));
  const timing = data.moduleSlug === "ps-park" ? "скоро" : "через 1 час";
  return `Ваша бронь заканчивается ${timing} (в ${data.endTime}).\n\n${data.resourceName}\nДата: ${data.date}\n\nХотите продлить? Позвоните нам: ${phone.displayPhone}.`;
}

// ─── Order: Placed ────────────────────────────────────────────────────────────

export function orderConfirmationHtml(data: TemplateData): string {
  const accent = "#F59E0B";
  const items = Array.isArray(data.items) ? data.items : [];
  const itemsHtml = items
    .map(
      (item: { name?: string; quantity?: number; price?: number }) =>
        `<tr>
          <td style="padding:4px 0;font-size:13px;color:#1d1d1f;">${item.name || "Позиция"}</td>
          <td style="padding:4px 0;font-size:13px;color:#86868b;text-align:center;">${item.quantity || 1}</td>
          <td style="padding:4px 0;font-size:13px;color:#1d1d1f;text-align:right;">${item.price || "—"} ₽</td>
        </tr>`
    )
    .join("");

  const content = `
    <h2 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#1d1d1f;letter-spacing:-0.4px;">
      Заказ #${data.orderNumber} принят!
    </h2>
    <p style="margin:0 0 24px;font-size:14px;color:#86868b;line-height:1.6;">
      ${data.deliveryTo ? `Доставим в офис ${data.deliveryTo}.` : "Заберите заказ на стойке кафе."}
    </p>

    ${
      items.length > 0
        ? `<table cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;">
        <thead>
          <tr>
            <th style="text-align:left;font-size:11px;color:#86868b;font-weight:600;padding-bottom:8px;border-bottom:1px solid #e5e5e5;">БЛЮДО</th>
            <th style="text-align:center;font-size:11px;color:#86868b;font-weight:600;padding-bottom:8px;border-bottom:1px solid #e5e5e5;">КОЛ-ВО</th>
            <th style="text-align:right;font-size:11px;color:#86868b;font-weight:600;padding-bottom:8px;border-bottom:1px solid #e5e5e5;">ЦЕНА</th>
          </tr>
        </thead>
        <tbody>
          ${itemsHtml}
        </tbody>
        <tfoot>
          <tr>
            <td colspan="2" style="padding-top:12px;font-size:14px;font-weight:700;color:#1d1d1f;border-top:1px solid #e5e5e5;">Итого</td>
            <td style="padding-top:12px;font-size:14px;font-weight:700;color:#1d1d1f;text-align:right;border-top:1px solid #e5e5e5;">${data.totalAmount} ₽</td>
          </tr>
        </tfoot>
      </table>`
        : `<p style="font-size:14px;color:#1d1d1f;font-weight:600;">Сумма: ${data.totalAmount} ₽</p>`
    }

    <p style="margin:20px 0 0;font-size:13px;color:#86868b;line-height:1.6;">
      Следите за статусом заказа — мы пришлём уведомление, когда он будет готов.
    </p>
  `;
  return emailLayout(content, { moduleSlug: "cafe", accentColor: accent, title: `Заказ #${data.orderNumber}` });
}

export function orderConfirmationText(data: TemplateData): string {
  return `Заказ #${data.orderNumber} принят!\n\nСумма: ${data.totalAmount} руб.${data.deliveryTo ? `\nДоставка в офис: ${data.deliveryTo}` : ""}`;
}

// ─── Order: Status Update ─────────────────────────────────────────────────────

const ORDER_STATUS_LABELS: Record<string, string> = {
  PREPARING: "готовится",
  READY: "готов — заберите его!",
  DELIVERED: "доставлен. Приятного аппетита!",
  CANCELLED: "отменён",
};

export function orderStatusHtml(data: TemplateData): string {
  const status = String(data.status || "");
  const label = ORDER_STATUS_LABELS[status] || status.toLowerCase();
  const accent = status === "CANCELLED" ? "#ef4444" : "#F59E0B";

  const content = `
    <h2 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#1d1d1f;letter-spacing:-0.4px;">
      Заказ #${data.orderNumber} ${label}
    </h2>
    ${
      status === "READY" && data.deliveryTo
        ? `<p style="margin:0;font-size:14px;color:#86868b;line-height:1.6;">Доставляем в офис ${data.deliveryTo}.</p>`
        : ""
    }
    ${
      status === "READY" && !data.deliveryTo
        ? `<p style="margin:0;font-size:14px;color:#86868b;line-height:1.6;">Заберите заказ на стойке кафе.</p>`
        : ""
    }
  `;
  return emailLayout(content, { moduleSlug: "cafe", accentColor: accent, title: `Заказ #${data.orderNumber}` });
}

export function orderStatusText(data: TemplateData): string {
  const status = String(data.status || "");
  const label = ORDER_STATUS_LABELS[status] || status.toLowerCase();
  return `Заказ #${data.orderNumber} ${label}.`;
}

// ─── Magic Link ───────────────────────────────────────────────────────────────

export function magicLinkHtml(data: TemplateData): string {
  const accent = "#0071e3";
  const url = String(data.url || "#");
  const expires = String(data.expires || "15 минут");

  const content = `
    <h2 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#1d1d1f;letter-spacing:-0.4px;">
      Войти в аккаунт
    </h2>
    <p style="margin:0 0 24px;font-size:14px;color:#86868b;line-height:1.6;">
      Нажмите кнопку ниже для входа в личный кабинет Деловой Парк. Ссылка действительна ${expires}.
    </p>
    ${primaryButton("Войти в аккаунт", url, accent)}
    <p style="margin:20px 0 0;font-size:12px;color:#aeaeb2;line-height:1.6;">
      Если кнопка не работает, скопируйте ссылку:<br>
      <a href="${url}" style="color:${accent};word-break:break-all;">${url}</a>
    </p>
    <p style="margin:12px 0 0;font-size:12px;color:#aeaeb2;">
      Если вы не запрашивали вход — проигнорируйте это письмо.
    </p>
  `;
  return emailLayout(content, { accentColor: accent, title: "Вход в Деловой Парк" });
}

export function magicLinkText(data: TemplateData): string {
  return `Войти в аккаунт Деловой Парк:\n${data.url}\n\nСсылка действительна ${data.expires || "15 минут"}.`;
}

// ─── Dispatcher ───────────────────────────────────────────────────────────────

type EmailTemplate = {
  subject: string;
  html: string;
  text: string;
};

function moduleAccent(moduleSlug: string): string {
  const accents: Record<string, string> = {
    gazebos: "#16A34A",
    "ps-park": "#7C3AED",
    cafe: "#F59E0B",
    auth: "#0071e3",
  };
  return accents[moduleSlug] || "#0071e3";
}

/**
 * Render an HTML email template for a given module + event.
 * Returns null if no template is registered for this combination.
 */
export function renderEmailTemplate(
  moduleSlug: string,
  eventType: string,
  data: TemplateData
): EmailTemplate | null {
  // Дата в письме — «сб, 10 октября», а не «2026-10-10» (места вызова шлют ISO).
  const d = { ...data, moduleSlug, date: formatEventDate(data.date) };

  switch (eventType) {
    case "booking.created":
      return {
        subject: `${bookingCreatedCopy(data).heading} — ${data.resourceName || "Деловой Парк"}`,
        html: bookingCreatedHtml(d),
        text: bookingCreatedText(d),
      };

    case "booking.confirmed":
      return {
        subject: `Бронирование подтверждено — ${data.resourceName || "Деловой Парк"}`,
        html: bookingConfirmationHtml(d),
        text: bookingConfirmationText(d),
      };

    case "booking.cancelled":
      return {
        subject: `Бронирование отменено — ${data.resourceName || "Деловой Парк"}`,
        html: bookingCancellationHtml(d),
        text: bookingCancellationText(d),
      };

    case "booking.rescheduled": {
      const title = "Бронирование перенесено";
      const resource = String(data.resourceName ?? "");
      const was = formatOldSlot(data);
      const oldSlot = was && `${was} МСК`;
      const newSlot = `${formatEventDate(data.date)} · ${data.startTime}–${data.endTime} МСК`;
      const phone = getPublicContact(moduleSlug);
      return {
        subject: title,
        text: `${title}\n\n${resource}\n${oldSlot ? `Было: ${oldSlot}\nСтало` : "Новое время"}: ${newSlot}\nТелефон: ${phone.displayPhone}`,
        html: emailLayout(`
          <h2>${title}</h2>
          <p>${escapeEmailHtml(resource)}</p>
          <p>${oldSlot ? `Было: ${escapeEmailHtml(oldSlot)}<br>Стало` : "Новое время"}: ${escapeEmailHtml(newSlot)}</p>
          <p>Вопросы по брони: <a href="tel:${phone.phone}">${phone.displayPhone}</a></p>
        `, { moduleSlug, accentColor: moduleAccent(moduleSlug), title }),
      };
    }

    case "booking.reminder":
      return {
        subject: `Напоминание: ${data.resourceName || "Деловой Парк"} через 1 час`,
        html: bookingReminderHtml(d),
        text: bookingReminderText(d),
      };

    case "booking.ending_soon":
      return {
        subject: `Продлить бронирование? ${data.resourceName || "Деловой Парк"} скоро заканчивается`,
        html: bookingEndingSoonHtml(d),
        text: bookingEndingSoonText(d),
      };

    case "order.placed":
      return {
        subject: `Заказ #${data.orderNumber} принят — Кафе Деловой Парк`,
        html: orderConfirmationHtml(d),
        text: orderConfirmationText(d),
      };

    case "order.ready":
    case "order.preparing":
    case "order.delivered":
    case "order.cancelled":
      return {
        subject: `Заказ #${data.orderNumber} — обновление статуса`,
        html: orderStatusHtml(d),
        text: orderStatusText(d),
      };

    default:
      return null;
  }
}
