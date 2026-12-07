import {
  getDemoFunding,
  fundDemoAccount,
} from "@/server/controllers/demo-funding-controller";
import { withExchangeAuth } from "@/server/utils/api-handler";

export const runtime = "nodejs";
export const GET = withExchangeAuth(getDemoFunding);
export const POST = withExchangeAuth(fundDemoAccount);
