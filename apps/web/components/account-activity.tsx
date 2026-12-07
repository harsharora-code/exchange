"use client";
import Link from "next/link";
import { useState } from "react";
import { Inbox, LoaderCircle, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { Button } from "./ui/button";
import { useAuth } from "./providers";
import type { ExchangeOrder } from "@/lib/exchange/types";
import { useAccount, AccountConnectionStatus } from "./account-provider";
export function useAccountData() {
  const { user } = useAuth();
  return { user, ...useAccount() };
}
export function AccountActivity() {
  const { user, data, error, pending, refresh } = useAccountData();
  const [cancelling, setCancelling] = useState<string | null>(null);
  async function cancel(id: string) {
    setCancelling(id);
    try {
      const res = await fetch(`/api/exchange/order/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      toast.success("Cancellation requested");
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Unable to cancel order.");
    } finally {
      setCancelling(null);
    }
  }
  function empty(label: string) {
    if (pending && !data)
      return (
        <div className="activity-empty">
          <LoaderCircle size={22} className="spin" />
          <p>Loading account data…</p>
        </div>
      );
    if (!user)
      return (
        <div className="activity-empty">
          <Inbox size={25} />
          <p>Your trading journey starts here.</p>
          <span>
            <Link href="/login">Log in</Link> or{" "}
            <Link href="/signup">create an account</Link> to view your {label}.
          </span>
        </div>
      );
    if (error)
      return (
        <div className="activity-empty">
          <p>{error}</p>
          <Button variant="secondary" size="sm" onClick={() => void refresh()}>
            <RefreshCw />
            Try again
          </Button>
        </div>
      );
    return (
      <div className="activity-empty">
        <Inbox size={25} />
        <p>No {label} yet.</p>
      </div>
    );
  }
  const open =
    data?.orders.filter((o) =>
      ["PENDING", "OPEN", "PARTIALLY_FILLED"].includes(o.status),
    ) ?? [];
  const orderTable = (orders: ExchangeOrder[], cancelable = false) => (
    <div className="table-scroll">
      <table className="activity-table">
        <thead>
          <tr>
            <th>Market</th>
            <th>Side</th>
            <th>Type</th>
            <th>Price</th>
            <th>Quantity / Filled</th>
            <th>Status</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => (
            <tr key={o.id}>
              <td>{o.marketId.replace("_", " / ")}</td>
              <td className={o.side === "BUY" ? "positive" : "negative"}>
                {o.side}
              </td>
              <td>{o.type}</td>
              <td>{o.price}</td>
              <td>
                {o.quantity} / {o.filledQuantity}
              </td>
              <td title={o.reason ?? undefined}>
                {o.status.replaceAll("_", " ")}
                {o.reason
                  ? ` · ${o.reason.replaceAll("_", " ").toLowerCase()}`
                  : ""}
              </td>
              <td>
                {cancelable && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={cancelling === o.id}
                    onClick={() => void cancel(o.id)}
                  >
                    Cancel
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <section className="account-activity panel">
      <Tabs defaultValue="orders">
        <div className="activity-header">
          <TabsList className="activity-tabs">
            <TabsTrigger value="orders">
              Open orders{data && <span>{open.length}</span>}
            </TabsTrigger>
            <TabsTrigger value="history">Order history</TabsTrigger>
            <TabsTrigger value="fills">Trade history</TabsTrigger>
            <TabsTrigger value="balances">Balances</TabsTrigger>
          </TabsList>
          <div className="account-live-actions">
            <AccountConnectionStatus />
            <Button
              variant="ghost"
              size="icon"
              aria-label="Refresh account data"
              onClick={() => void refresh()}
              disabled={pending}
            >
              <RefreshCw size={14} />
            </Button>
          </div>
        </div>
        <TabsContent value="orders">
          {open.length ? orderTable(open, true) : empty("open orders")}
        </TabsContent>
        <TabsContent value="history">
          {data?.orders.length
            ? orderTable(data.orders)
            : empty("order history")}
        </TabsContent>
        <TabsContent value="fills">
          {data?.fills.length ? (
            <div className="table-scroll">
              <table className="activity-table">
                <thead>
                  <tr>
                    <th>Market</th>
                    <th>Side</th>
                    <th>Price</th>
                    <th>Quantity</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {data.fills.map((f) => (
                    <tr key={f.id}>
                      <td>{f.marketId.replace("_", " / ")}</td>
                      <td>{f.side}</td>
                      <td>{f.price}</td>
                      <td>{f.quantity}</td>
                      <td>{new Date(f.createdAt).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            empty("trade history")
          )}
        </TabsContent>
        <TabsContent value="balances">
          {data?.balances.length ? (
            <div className="table-scroll">
              <table className="activity-table">
                <thead>
                  <tr>
                    <th>Asset</th>
                    <th>Available</th>
                    <th>Reserved</th>
                  </tr>
                </thead>
                <tbody>
                  {data.balances.map((b) => (
                    <tr key={b.asset}>
                      <td>{b.asset}</td>
                      <td>{b.available}</td>
                      <td>{b.reserved}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            empty("balances")
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}
