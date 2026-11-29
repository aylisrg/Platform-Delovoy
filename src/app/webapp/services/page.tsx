"use client";
import { useTelegram } from "@/components/webapp/TelegramProvider";
import { buildNavigation } from "@/lib/webapp/navigation";
import { canViewBusinessAnalytics } from "@/lib/webapp/types";
import { Card, ListItem, SectionHeader } from "@/components/webapp/ui";
export default function ServicesPage() {
  const { capabilities, user, haptic } = useTelegram();
  const { services } = buildNavigation(capabilities);
  return (
    <div className="space-y-6 px-4 py-6">
      <h1 className="text-2xl font-bold">Услуги парка</h1>
      <section>
        <SectionHeader>Отдых и кафе</SectionHeader>
        <Card>
          {services.map((service) => (
            <ListItem
              key={service.href}
              href={service.href}
              title={service.label}
              icon={service.icon}
              chevron
              onClick={() => haptic.selection()}
            />
          ))}
        </Card>
      </section>
      <section>
        <SectionHeader>Мои заказы и визиты</SectionHeader>
        <Card>
          <ListItem
            href="/webapp/bookings"
            title="Бронирования"
            icon="calendar"
            chevron
          />
          <ListItem
            href="/webapp/cafe/orders"
            title="Заказы кафе"
            icon="receipt"
            chevron
          />
        </Card>
      </section>
      <section>
        <SectionHeader>На сайте</SectionHeader>
        <Card>
          <ListItem
            href="/rental"
            title="Аренда офиса"
            icon="building"
            chevron
          />
          <ListItem
            href="/avtostoyanka"
            title="Автостоянка"
            icon="map-pin"
            chevron
          />
        </Card>
      </section>
      {capabilities.isStaff && (
        <section>
          <SectionHeader>Для команды</SectionHeader>
          <Card>
            <ListItem
              href="/webapp/notifications"
              title="Центр уведомлений"
              icon="bell"
              chevron
            />
            {canViewBusinessAnalytics(user, capabilities) && (
              <ListItem
                href="/webapp/business-analytics"
                title="Показатели бизнеса"
                icon="card"
                chevron
              />
            )}
          </Card>
        </section>
      )}
    </div>
  );
}
