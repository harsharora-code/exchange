"use client";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  AccountSessionExpired,
  accountSocketUrl,
  createAccountClient,
} from "@/lib/exchange/account-client";
import type { AccountState } from "@/lib/exchange/account-client";
import type { AccountSnapshot } from "@/lib/exchange/types";

type AccountContextValue = AccountState & { refresh: () => Promise<boolean> };
const AccountContext = createContext<AccountContextValue | null>(null);

export function AccountProvider({
  userId,
  onUnauthorized,
  children,
  websocketPort = 3001,
}: {
  userId: string | null;
  onUnauthorized: () => void;
  children: React.ReactNode;
  websocketPort?: number;
}) {
  const latestIdentity = useRef(userId);
  const expired = useRef(onUnauthorized);
  latestIdentity.current = userId;
  expired.current = onUnauthorized;
  const client = useMemo(
    () =>
      createAccountClient({
        userId,
        onUnauthorized() {
          if (latestIdentity.current === userId) expired.current();
        },
        async fetchSnapshot(signal) {
          const response = await fetch("/api/exchange/account", {
            cache: "no-store",
            signal,
          });
          if (response.status === 401) throw new AccountSessionExpired();
          if (!response.ok) throw new Error("Unable to load account data");
          return (await response.json()).data as AccountSnapshot;
        },
        createSocket(cursor) {
          const url = accountSocketUrl(
            window.location,
            process.env.NEXT_PUBLIC_WEBSOCKET_URL,
            websocketPort,
          );
          url.searchParams.set("after", cursor);
          return new WebSocket(url);
        },
      }),
    [userId, websocketPort],
  );
  const state = useSyncExternalStore(
    client.subscribe,
    client.getSnapshot,
    client.getServerSnapshot,
  );
  useEffect(() => {
    client.start();
    const refresh = () => {
      void client.refresh();
    };
    const resume = () => {
      client.resume();
    };
    const visible = () => {
      if (!document.hidden) resume();
    };
    const offline = () => client.offline();
    window.addEventListener("exchange-refresh", refresh);
    window.addEventListener("online", resume);
    window.addEventListener("offline", offline);
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", visible);
    return () => {
      client.stop();
      window.removeEventListener("exchange-refresh", refresh);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", offline);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [client]);
  return (
    <AccountContext.Provider value={{ ...state, refresh: client.refresh }}>
      {children}
    </AccountContext.Provider>
  );
}

export function useAccount() {
  const context = useContext(AccountContext);
  if (!context) throw new Error("Missing account provider");
  return context;
}

export function AccountConnectionStatus() {
  const { connection, data, refresh } = useAccount();
  if (connection === "disconnected" || connection === "session-expired")
    return null;
  const label =
    connection === "live"
      ? "Live updates"
      : connection === "offline"
        ? "Updates delayed"
        : connection === "connecting" && !data
          ? "Connecting"
          : connection === "connecting"
            ? "Syncing"
            : "Reconnecting";
  return (
    <button
      type="button"
      className="account-connection"
      data-state={connection}
      aria-label={`Account updates: ${label}`}
      title={
        connection === "live"
          ? "Account updates are connected"
          : "Refreshing account data while live updates reconnect"
      }
      onClick={() => {
        void refresh();
      }}
    >
      <span aria-hidden="true" />
      {label}
    </button>
  );
}
