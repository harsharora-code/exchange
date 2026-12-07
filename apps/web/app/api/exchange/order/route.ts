import { createOrder } from "@/server/controllers/exchange-controller";
import { withExchangeAuth } from "@/server/utils/api-handler";
export const runtime = "nodejs";
export const POST = withExchangeAuth(createOrder);
