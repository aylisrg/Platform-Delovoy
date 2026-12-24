import { AnalyticsDashboard } from "@/components/admin/shared/analytics-dashboard";

export const dynamic = "force-dynamic";

export default function GazebosAnalyticsPage() {
  return <AnalyticsDashboard moduleSlug="gazebos" resourcesLabel="беседки" />;
}
