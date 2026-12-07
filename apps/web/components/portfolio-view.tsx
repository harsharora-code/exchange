"use client";
import Link from "next/link";
import { useState } from "react";
import {
  Wallet,
  ArrowDownToLine,
  ArrowUpFromLine,
  ShieldCheck,
  PlugZap,
  Search,
  LoaderCircle,
} from "lucide-react";
import { useAccountData } from "./account-activity";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { DemoFundingCard } from "./demo-funding-card";
import { AccountConnectionStatus } from "./account-provider";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "./ui/dialog";
export function PortfolioView() {
  const { user, data, error, pending, refresh } = useAccountData();
  const [dialog, setDialog] = useState<"Deposit" | "Withdraw" | null>(null);
  const [search, setSearch] = useState("");
  const quoteBalance = data?.balances.find(
    (balance) => balance.asset === "USDC",
  );
  const balances =
    data?.balances.filter((b) =>
      b.asset.toLowerCase().includes(search.toLowerCase()),
    ) ?? [];
  return (
    <div className="portfolio-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">YOUR ASSETS, TOGETHER</span>
          <h1>Your portfolio.</h1>
          <p>A clear picture of everything you hold.</p>
        </div>
        <div className="portfolio-actions">
          <AccountConnectionStatus />
          <Button variant="secondary" onClick={() => setDialog("Withdraw")}>
            <ArrowUpFromLine />
            Withdraw
          </Button>
          <Button onClick={() => setDialog("Deposit")}>
            <ArrowDownToLine />
            Deposit
          </Button>
        </div>
      </div>
      {user && <DemoFundingCard key={user.id} userId={user.id} />}
      <section className="portfolio-overview panel">
        <div>
          <span className="muted">Total portfolio value</span>
          <h2>
            — <small>USDC</small>
          </h2>
          <span className="portfolio-hint">
            Portfolio valuation is not available yet.
          </span>
        </div>
        <div className="portfolio-overview-art" aria-hidden="true">
          <div />
          <div />
          <div />
          <Wallet size={34} />
        </div>
        <div className="portfolio-stat">
          <span>Available to trade</span>
          <strong>
            {quoteBalance?.available ?? "—"} <small>USDC</small>
          </strong>
        </div>
        <div className="portfolio-stat">
          <span>Reserved in orders</span>
          <strong>
            {quoteBalance?.reserved ?? "—"} <small>USDC</small>
          </strong>
        </div>
      </section>
      {user && (
        <div className="account-ready">
          <ShieldCheck size={20} />
          <div>
            <strong>Welcome, {user.name}.</strong>
            <span>
              Your account is ready to trade. Your available and reserved
              balances appear below.
            </span>
          </div>
          <Link href="/settings">Manage account</Link>
        </div>
      )}
      <section className="assets-panel panel">
        <div className="assets-header">
          <h2>Your assets</h2>
          <div className="market-search">
            <Search size={15} />
            <Input
              aria-label="Search portfolio assets"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search assets"
            />
          </div>
        </div>
        <div className="table-scroll">
          <table className="activity-table">
            <thead>
              <tr>
                <th>Asset</th>
                <th>Available balance</th>
                <th>Reserved balance</th>
              </tr>
            </thead>
            <tbody>
              {balances.map((b) => (
                <tr key={b.asset}>
                  <td>{b.asset}</td>
                  <td>{b.available}</td>
                  <td>{b.reserved}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!balances.length && (
          <div className="portfolio-empty">
            {pending ? (
              <LoaderCircle className="spin" size={32} />
            ) : error === "CORE_NOT_CONNECTED" ? (
              <PlugZap size={32} />
            ) : (
              <Wallet size={32} />
            )}
            <h3>
              {!user
                ? "Your portfolio starts here"
                : error === "CORE_NOT_CONNECTED"
                  ? "Ready for your first chapter"
                  : "No assets to display"}
            </h3>
            <p>
              {!user
                ? "Log in or create an account to keep track of your assets."
                : error === "CORE_NOT_CONNECTED"
                  ? "Balances will appear when the exchange core is connected."
                  : error || "Your assets will appear here."}
            </p>
            {!user ? (
              <Button asChild>
                <Link href="/login?next=/portfolio">Log in</Link>
              </Button>
            ) : error && error !== "CORE_NOT_CONNECTED" ? (
              <Button variant="secondary" onClick={() => void refresh()}>
                Try again
              </Button>
            ) : (
              <Button asChild variant="secondary">
                <Link href="/markets">Explore markets</Link>
              </Button>
            )}
          </div>
        )}
      </section>
      <Dialog
        open={!!dialog}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      >
        <DialogContent>
          <span className="dialog-icon">
            {dialog === "Deposit" ? <ArrowDownToLine /> : <ArrowUpFromLine />}
          </span>
          <DialogTitle className="dialog-title">{dialog} assets</DialogTitle>
          <DialogDescription className="dialog-description">
            {!user
              ? "Log in to manage your assets."
              : "Asset transfers are not available yet. Deposits and withdrawals will be enabled when the custody and transfer services are connected."}
          </DialogDescription>
          {!user && (
            <Button asChild className="mt-5">
              <Link href="/login?next=/portfolio">Log in</Link>
            </Button>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
