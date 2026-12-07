import { getOrders } from "@/server/controllers/exchange-controller";
import { withExchangeAuth } from "@/server/utils/api-handler";
export const runtime = "nodejs";
export const GET = withExchangeAuth(getOrders);
