import {
  cancelOrder,
  getOrder,
} from "@/server/controllers/exchange-controller";
import { withExchangeAuth } from "@/server/utils/api-handler";
export const runtime = "nodejs";
export const GET = withExchangeAuth<{ orderId: string }>(getOrder);
export const DELETE = withExchangeAuth<{ orderId: string }>(cancelOrder);
