"use client";
import Link from "next/link";
import { useRef, useState, useEffect } from "react";
import { Info, LockKeyhole, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { useAccountData } from "./account-activity";
import type { Market } from "@/lib/exchange/market-data";
import { money } from "@/lib/utils";
export function OrderForm({
  market,
  selectedPrice,
  lastPrice,
}: {
  market: Market;
  selectedPrice: { value: string } | null;
  lastPrice: string | null;
}) {
  const { user, data } = useAccountData();
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [type, setType] = useState<"LIMIT" | "MARKET">("LIMIT");
  const [price, setPrice] = useState("");
  const [quantity, setQuantity] = useState("");
  const [postOnly, setPostOnly] = useState(false);
  const [pending, setPending] = useState(false);
  const key = useRef<string | null>(null);
  const initializedPrice = useRef(false);
  useEffect(() => {
    if (selectedPrice) {
      setPrice(selectedPrice.value);
      initializedPrice.current = true;
      key.current = null;
    }
  }, [selectedPrice]);
  useEffect(() => {
    if (!initializedPrice.current && lastPrice) {
      initializedPrice.current = true;
      setPrice((current) => current || lastPrice);
    }
  }, [lastPrice]);
  const effectivePrice = price;
  const available = data?.balances.find(
    (b) => b.asset === (side === "BUY" ? "USDC" : market.symbol),
  )?.available;
  const estimate =
    Number(quantity) *
    (type === "LIMIT"
      ? Number(effectivePrice)
      : lastPrice === null
        ? NaN
        : Number(lastPrice));
  function changed() {
    key.current = null;
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    key.current ??= crypto.randomUUID();
    try {
      const res = await fetch("/api/exchange/order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          marketId: market.id,
          side,
          type,
          quantity,
          ...(type === "LIMIT" ? { price: effectivePrice } : {}),
          postOnly: type === "LIMIT" && postOnly,
          idempotencyKey: key.current,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      toast.success("Order submitted");
      key.current = null;
      setQuantity("");
      window.dispatchEvent(new Event("exchange-refresh"));
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Unable to submit this order.",
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <aside className="order-entry panel">
      <div className="order-entry-heading">
        <h2>Place order</h2>
        <Info size={15} className="muted" />
      </div>
      <div className="order-sides" role="group" aria-label="Order side">
        <button
          className={side === "BUY" ? "buy selected" : ""}
          onClick={() => {
            setSide("BUY");
            changed();
          }}
        >
          Buy
        </button>
        <button
          className={side === "SELL" ? "sell selected" : ""}
          onClick={() => {
            setSide("SELL");
            changed();
          }}
        >
          Sell
        </button>
      </div>
      <div className="order-types" role="group" aria-label="Order type">
        {(["LIMIT", "MARKET"] as const).map((t) => (
          <button
            key={t}
            className={type === t ? "active" : ""}
            onClick={() => {
              setType(t);
              changed();
            }}
          >
            {t === "LIMIT" ? "Limit" : "Market"}
          </button>
        ))}
      </div>
      <form onSubmit={submit}>
        <div className="available-balance">
          <span>Available balance</span>
          <strong>
            {available ?? "—"}{" "}
            <small>{side === "BUY" ? "USDC" : market.symbol}</small>
          </strong>
        </div>
        {type === "LIMIT" ? (
          <label className="order-label" htmlFor="order-price">
            Price
            <div className="unit-input">
              <Input
                id="order-price"
                placeholder="Enter a limit price"
                inputMode="decimal"
                value={effectivePrice}
                onChange={(e) => {
                  initializedPrice.current = true;
                  setPrice(e.target.value);
                  changed();
                }}
                required
                pattern="[0-9]+(\.[0-9]+)?"
              />
              <span>USDC</span>
            </div>
          </label>
        ) : (
          <div className="market-price-note">
            <span>Execution price</span>
            <strong>Best available price</strong>
            <small>
              Executes at the available prices when your order is processed.
            </small>
          </div>
        )}
        <label className="order-label" htmlFor="order-quantity">
          Quantity
          <div className="unit-input">
            <Input
              id="order-quantity"
              placeholder="0.00"
              inputMode="decimal"
              value={quantity}
              onChange={(e) => {
                setQuantity(e.target.value);
                changed();
              }}
              required
              pattern="[0-9]+(\.[0-9]+)?"
            />
            <span>{market.symbol}</span>
          </div>
        </label>
        <div className="order-estimate">
          <span>Estimated order value</span>
          <strong>
            {Number.isFinite(estimate) ? money(estimate) : "—"}
            <small> USDC</small>
          </strong>
        </div>
        {type === "LIMIT" && (
          <label className="checkbox-line">
            <input
              type="checkbox"
              checked={postOnly}
              onChange={(e) => {
                setPostOnly(e.target.checked);
                changed();
              }}
            />
            <span>Post only</span>
            <span title="Only add liquidity. Orders that would execute immediately are rejected.">
              <Info size={13} />
            </span>
          </label>
        )}
        {user ? (
          <Button
            className={`trade-submit ${side === "BUY" ? "buy-button" : "sell-button"}`}
            disabled={
              pending ||
              !quantity ||
              Number(quantity) <= 0 ||
              (type === "LIMIT" &&
                (!effectivePrice || Number(effectivePrice) <= 0))
            }
            type="submit"
          >
            {pending && <LoaderCircle className="spin" />}
            {side === "BUY" ? "Buy" : "Sell"} {market.symbol}
          </Button>
        ) : (
          <div className="order-auth">
            <Button asChild className="trade-submit">
              <Link href={`/signup?next=/trade/${market.id}`}>
                Sign up to trade
              </Link>
            </Button>
            <Button asChild variant="secondary">
              <Link href={`/login?next=/trade/${market.id}`}>Log in</Link>
            </Button>
          </div>
        )}
        <div className="order-fees">
          <span>Maker / Taker fee</span>
          <span>0% / 0%</span>
        </div>
      </form>
      <div className="core-note">
        <LockKeyhole size={15} />
        <div>
          <strong>Your next move starts here.</strong>
          <p>
            {user
              ? "Trade using your available balance. Check order history for execution updates."
              : "Create an account to get ready for trading."}
          </p>
        </div>
      </div>
      <div className="order-bottom">
        <span>Spot trading</span>
        <span>{market.symbol} / USDC</span>
      </div>
    </aside>
  );
}
