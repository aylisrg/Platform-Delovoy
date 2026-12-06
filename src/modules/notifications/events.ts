/**
 * Event routing configuration.
 * Maps event types to whether they trigger client and/or admin notifications.
 */

type EventRoute = {
  client: boolean;
  admin: boolean;
  /**
   * `direct` — staff get it only through individual paths (personal
   * subscription / on-by-default), never the module group chat or the admin
   * SSE: the shift channel already has its own copy (dispatchModuleChannel).
   */
  staff?: "direct";
  /** Which preference category controls this event for client opt-out */
  category?: "booking" | "order" | "reminder";
};

export const EVENT_ROUTING: Record<string, EventRoute> = {
  // In-app inbox only: the daily scheduler never calls external dispatch.
  "telephony.daily_summary": { client: false, admin: false },
  // Telegram copy of the same summary — dispatched by the telephony scheduler
  // through the staff resolver, not by notify().
  "telephony.daily_summary_telegram": { client: false, admin: false },
  // Weekly business report — own delivery (analytics/business-reports.ts).
  "analytics.business_weekly": { client: false, admin: false },
  "analytics.business_monthly": { client: false, admin: false },
  // Bookings (gazebos, ps-park)
  "booking.created": { client: true, admin: true, category: "booking" },
  "booking.confirmed": { client: true, admin: false, category: "booking" },
  "booking.cancelled": { client: true, admin: true, category: "booking" },
  // Перенос даты/времени/беседки менеджером (#433). Admin-группа не участвует
  // (перенос делает сам менеджер) — только клиент и выделенный канал.
  "booking.rescheduled": { client: true, admin: false, staff: "direct", category: "booking" },
  "booking.reminder": { client: true, admin: false, category: "reminder" },
  // За 1 час до ОКОНЧАНИЯ брони — предложение продлить. Клиенту (если есть
  // канал) + выделенный Telegram-канал беседок обслуживается отдельно
  // (dispatchModuleChannel), где у админа есть ссылка на продление.
  "booking.ending_soon": { client: true, admin: false, staff: "direct", category: "reminder" },
  // Канал-only событие «бронь оплачена»: ни client, ни admin через notify()
  // (оба false — notify находит роутинг, ничего не шлёт и не варнит), а
  // выделенный Telegram-канал обслуживается dispatchModuleChannel отдельно.
  "booking.paid": { client: false, admin: false },
  // Канал-only событие «админ принял бронь по телефону» (#437). Клиент уже
  // получает обычное booking.confirmed DM отдельным enqueueNotification —
  // это второе, параллельное событие только для канала смены, чтобы не
  // трогать client/admin-роутинг booking.confirmed (он также приходит от
  // публичных броней после ручного подтверждения, где второй пост не нужен).
  // Лично сотрудникам (каталог «Бронь по телефону») — без группового чата.
  "booking.admin_created": { client: false, admin: false, staff: "direct" },

  // Cafe orders
  "order.placed": { client: true, admin: true, category: "order" },
  "order.preparing": { client: true, admin: false, category: "order" },
  "order.ready": { client: true, admin: false, category: "order" },
  "order.delivered": { client: true, admin: false, category: "order" },
  "order.cancelled": { client: true, admin: true, category: "order" },
  // Канал-only «заказ оплачен» (зеркало booking.paid): админ-группа получает
  // общий payment.succeeded, а выделенный Telegram-канал кафе — подробный
  // состав заказа через dispatchModuleChannel.
  "order.paid": { client: false, admin: false },

  // Rental contracts (admin-only)
  "contract.created": { client: false, admin: true },
  "contract.expiring": { client: false, admin: true },

  // Rental inquiries (admin-only)
  "inquiry.created": { client: false, admin: true },

  // Avito integration — lead came in via Messenger (PR-2).
  "avito.lead.new": { client: false, admin: true },

  // Online payments (YooKassa) — see docs/requirements/2026-07-09-payments-module-prd.md
  "payment.succeeded": { client: true, admin: true },
  "payment.canceled": { client: true, admin: false },
  "payment.refund.succeeded": { client: true, admin: true },

  // Релиз выкачен на прод. Dispatch-only: маршрутизируется через dispatch() и
  // явные строки NotificationEventPreference (announceRelease в release-notify.ts),
  // legacy notify() для него не используется — оба флага false, как у booking.paid.
  // См. ADR docs/architecture/2026-08-13-miniapp-role-rebuild-adr.md §4, §6.
  "system.release": { client: false, admin: false },
};
