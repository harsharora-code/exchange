import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import * as exchangeService from "../services/exchange-service";
import {
  createOrderSchema,
  orderIdSchema,
  symbolSchema,
} from "../schemas/exchange-schema";
import { HttpError } from "../utils/http-error";
import { readJson } from "../utils/read-json";
type AuthContext = { userId: string };

export async function createOrder(
  request: NextRequest,
  { userId }: AuthContext,
) {
  const input = createOrderSchema.parse(await readJson(request));
  const marketId = input.marketId;
  const side = input.side;
  const type = input.type;
  const quantity = input.quantity;
  const price = input.price;
  const idempotencyKey = input.idempotencyKey;

  const order = await exchangeService.createOrder(userId, input);
  return NextResponse.json({ data: order }, { status: 201 });
}
export async function cancelOrder(
  _request: NextRequest,
  { userId, params }: AuthContext & { params: { orderId: string } },
) {
  await exchangeService.cancelOrder(
    userId,
    orderIdSchema.parse(params.orderId),
  );
  return NextResponse.json(
    { ok: true, status: "CANCELLATION_REQUESTED" },
    { status: 202 },
  );
}
export async function getOrder(
  _request: NextRequest,
  { userId, params }: AuthContext & { params: { orderId: string } },
) {
  const order = await exchangeService.getOrder(
    userId,
    orderIdSchema.parse(params.orderId),
  );
  if (!order) throw new HttpError(404, "Order not found.", "ORDER_NOT_FOUND");
  return NextResponse.json({ data: order });
}
export async function getDepth(
  _request: NextRequest,
  { params }: AuthContext & { params: { symbol: string } },
) {
  return NextResponse.json({
    data: await exchangeService.getDepth(symbolSchema.parse(params.symbol)),
  });
}
export async function getBalance(
  _request: NextRequest,
  { userId }: AuthContext,
) {
  return NextResponse.json({ data: await exchangeService.getBalances(userId) });
}
export async function getOrders(
  _request: NextRequest,
  { userId }: AuthContext,
) {
  return NextResponse.json({ data: await exchangeService.getOrders(userId) });
}
export async function getFills(_request: NextRequest, { userId }: AuthContext) {
  return NextResponse.json({ data: await exchangeService.getFills(userId) });
}
export async function getAccount(
  _request: NextRequest,
  { userId }: AuthContext,
): Promise<NextResponse> {
  return NextResponse.json({
    data: await exchangeService.getAccountSnapshot(userId),
  });
}
