import { NextRequest } from "next/server";
import { apiResponse, apiServerError } from "@/lib/api-response";
import { rateLimit } from "@/lib/rate-limit";
import { listPublicSkus } from "@/modules/inventory/service";

/**
 * GET /api/inventory — public list of active SKUs with stock
 */
export async function GET(request: NextRequest) {
  try {
    const limited = await rateLimit(request, "public");
    if (limited) return limited;

    const skus = await listPublicSkus();

    const data = skus.map((sku) => ({
      ...sku,
      outOfStock: sku.stockQuantity === 0,
    }));

    return apiResponse(data);
  } catch {
    return apiServerError();
  }
}
