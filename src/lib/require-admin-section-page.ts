import { redirect } from "next/navigation";
import { auth } from "./auth";
import { getUserAdminSections, type AdminSection } from "./permissions";

/**
 * Проверка раздела для серверной страницы `/admin/**`, которая сама читает БД.
 * Звать первой строкой, до любых запросов за данными.
 *
 * `proxy.ts` решает только по claim `adminSections` из JWT: снятый раздел или
 * понижение роли доходят до него с задержкой. Страница же отдаёт данные сразу
 * в HTML, поэтому сверяется с текущими грантами — той же политикой, что и
 * `requireAdminSection()` в API: ADMIN владеет gazebos/ps-park/inventory по
 * роли, без записи в AdminPermission (`hasAdminSectionAccess` её требует).
 */
export async function requireAdminSectionPage(section: AdminSection) {
  const session = await auth();
  if (!session?.user?.id) redirect("/auth/signin");

  const sections = await getUserAdminSections(session.user.id);
  if (!sections.includes(section)) redirect("/admin/forbidden");

  return session;
}
