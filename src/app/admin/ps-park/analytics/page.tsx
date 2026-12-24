import { AnalyticsDashboard } from "@/components/admin/shared/analytics-dashboard";

export const dynamic = "force-dynamic";

export default function PSParkAnalyticsPage() {
  return <AnalyticsDashboard moduleSlug="ps-park" resourcesLabel="столы" />;
}
