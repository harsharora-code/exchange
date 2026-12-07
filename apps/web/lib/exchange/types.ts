/** Strings are intentional: the frontend must not determine financial precision. */
export type Decimal = string;
export type OrderRequest = {
  marketId: string;
  side: "BUY" | "SELL";
  type: "LIMIT" | "MARKET";
  quantity: Decimal;
  price?: Decimal;
  postOnly: boolean;
  idempotencyKey: string;
};
export type ExchangeOrder = {
  id: string;
  marketId: string;
  side: "BUY" | "SELL";
  type: "LIMIT" | "MARKET";
  quantity: Decimal;
  filledQuantity: Decimal;
  price: Decimal | null;
  status:
    | "PENDING"
    | "OPEN"
    | "PARTIALLY_FILLED"
    | "FILLED"
    | "CANCELLED"
    | "REJECTED";
  createdAt: string;
  reason?: string | null;
};
export type AssetBalance = {
  asset: string;
  available: Decimal;
  reserved: Decimal;
};
export type DemoFundingStatus = {
  enabled: boolean;
  claimed: boolean;
  amounts: { asset: string; amount: string }[];
  transactionId?: string;
  claimedAt?: string;
};
export type ExchangeFill = {
  id: string;
  marketId: string;
  side: "BUY" | "SELL";
  price: Decimal;
  quantity: Decimal;
  createdAt: string;
};
export type AccountData = {
  orders: ExchangeOrder[];
  balances: AssetBalance[];
  fills: ExchangeFill[];
};
export type AccountSnapshot = AccountData & { cursor: string; userId: string };
/** Server contract. Authenticated user identity comes from the session. */
export type DepthSnapshot = {
  marketId: string;
  sequence: string;
  bids: [Decimal, Decimal][];
  asks: [Decimal, Decimal][];
};
export interface ExchangeService {
  createOrder(userId: string, request: OrderRequest): Promise<ExchangeOrder>;
  cancelOrder(userId: string, orderId: string): Promise<void>;
  getOrder(userId: string, orderId: string): Promise<ExchangeOrder | null>;
  getDepth(symbol: string): Promise<DepthSnapshot>;
  getOrders(userId: string): Promise<ExchangeOrder[]>;
  getBalances(userId: string): Promise<AssetBalance[]>;
  getFills(userId: string): Promise<ExchangeFill[]>;
}
