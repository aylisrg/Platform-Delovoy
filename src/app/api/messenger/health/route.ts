import { NextResponse } from "next/server";
import { getHealthMetrics } from "@/modules/messenger/service";

export async function GET() {
  try {
    const { chatCount, messageCount } = await getHealthMetrics();
    return NextResponse.json({
      module: "messenger",
      status: "healthy",
      timestamp: new Date().toISOString(),
      metrics: { chatCount, messageCount },
    });
  } catch (error) {
    // Проба публичная: текст ошибки называет адрес базы, поэтому он только в журнале.
    console.error("[messenger/health]", error);
    return NextResponse.json(
      {
        module: "messenger",
        status: "unhealthy",
        timestamp: new Date().toISOString(),
      },
      { status: 503 },
    );
  }
}
