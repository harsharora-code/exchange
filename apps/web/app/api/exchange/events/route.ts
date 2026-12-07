import { getEvents } from "@/server/controllers/result-controller";
import { withExchangeAuth } from "@/server/utils/api-handler";
export const runtime = "nodejs";
export const GET = withExchangeAuth(getEvents);
