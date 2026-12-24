import { apiError } from "@/lib/api-response";
import type { RentalError } from "./service";

/** Чужая или отсутствующая запись — 404, запрет действия — 403, остальное — 400. */
export function rentalErrorResponse(error: RentalError) {
  if (error.code.endsWith("_NOT_FOUND")) return apiError(error.code, error.message, 404);
  if (error.code === "TERMINATE_REQUIRED") return apiError(error.code, error.message, 403);
  return apiError(error.code, error.message);
}
