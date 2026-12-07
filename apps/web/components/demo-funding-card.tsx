"use client";
import { useEffect, useRef, useState } from "react";
import { Check, FlaskConical, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import type { DemoFundingStatus } from "@/lib/exchange/types";
import { Button } from "./ui/button";

export function DemoFundingCard({ userId }: { userId: string }) {
  const [status, setStatus] = useState<DemoFundingStatus | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [reload, setReload] = useState(0);
  const claimRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setStatus(null);
    setError("");
    void (async () => {
      try {
        const response = await fetch("/api/exchange/demo-funding", {
          cache: "no-store",
          signal: controller.signal,
        });
        const body = await response.json();
        if (!response.ok)
          throw new Error(body.error ?? "Unable to load demo funding.");
        if (!controller.signal.aborted) setStatus(body.data);
      } catch (cause) {
        if (!controller.signal.aborted)
          setError(
            cause instanceof Error
              ? cause.message
              : "Unable to load demo funding.",
          );
      }
    })();
    return () => {
      controller.abort();
      claimRequest.current?.abort();
    };
  }, [userId, reload]);

  async function claim() {
    if (pending || status?.claimed) return;
    const controller = new AbortController();
    claimRequest.current = controller;
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/exchange/demo-funding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        signal: controller.signal,
      });
      const body = await response.json();
      if (!response.ok)
        throw new Error(body.error ?? "Unable to add demo funds.");
      if (controller.signal.aborted) return;
      setStatus(body.data);
      window.dispatchEvent(new Event("exchange-refresh"));
      toast.success(
        body.data.alreadyClaimed
          ? "Demo funds already added"
          : "Demo funds added",
      );
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error ? cause.message : "Unable to add demo funds.",
        );
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }
  if (status?.enabled === false || (!status && !error)) return null;
  return (
    <section className="demo-funding-card panel" aria-label="Demo funding">
      <div className="demo-funding-heading">
        <FlaskConical size={20} aria-hidden="true" />
        <div>
          <h2>Try trading with demo funds</h2>
          <p>
            A one-time balance for practice. Demo assets have no cash value.
          </p>
        </div>
      </div>
      {status && (
        <ul className="demo-funding-amounts">
          {status.amounts.map(({ asset, amount }) => (
            <li key={asset}>
              <strong>{Number(amount).toLocaleString("en-US")}</strong> {asset}
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="demo-funding-error" role="alert">
          {error}
        </p>
      )}
      <div className="demo-funding-footer">
        <span>
          {status?.claimed
            ? "Your demo funds have been added. You can start trading."
            : "Available once per account."}
        </span>
        {status ? (
          <Button
            variant={status.claimed ? "secondary" : "default"}
            disabled={pending || status.claimed}
            onClick={() => void claim()}
          >
            {pending ? (
              <LoaderCircle className="spin" />
            ) : status.claimed ? (
              <Check />
            ) : (
              <FlaskConical />
            )}
            {pending
              ? "Adding funds…"
              : status.claimed
                ? "Demo funds added"
                : "Add demo funds"}
          </Button>
        ) : (
          <Button
            variant="secondary"
            onClick={() => setReload((value) => value + 1)}
          >
            Try again
          </Button>
        )}
      </div>
    </section>
  );
}
