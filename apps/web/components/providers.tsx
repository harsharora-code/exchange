"use client";
import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
} from "react";
import { Toaster } from "sonner";
import type { User } from "@/lib/auth-store";
import { AccountProvider } from "./account-provider";
import { MarketDataProvider } from "./market-data-provider";
type AuthContextValue = {
  user: User | null;
  setUser: (user: User | null) => void;
  logout: () => Promise<void>;
};
const AuthContext = createContext<AuthContextValue | null>(null);
export function Providers({
  children,
  initialUser,
  websocketPort = 3001,
}: {
  children: React.ReactNode;
  initialUser: User | null;
  websocketPort?: number;
}) {
  const [user, setUser] = useState(initialUser);
  useEffect(() => {
    setUser(initialUser);
  }, [initialUser]);
  const logout = useCallback(async () => {
    const response = await fetch("/api/auth/logout", { method: "POST" });
    if (!response.ok) throw new Error("Unable to log out. Please try again.");
    setUser(null);
    window.location.assign("/login");
  }, []);
  return (
    <AuthContext.Provider value={{ user, setUser, logout }}>
      <AccountProvider
        websocketPort={websocketPort}
        userId={user?.id ?? null}
        onUnauthorized={() => setUser(null)}
      >
        <MarketDataProvider websocketPort={websocketPort}>
          {children}
        </MarketDataProvider>
      </AccountProvider>
      <Toaster theme="dark" richColors position="bottom-right" closeButton />
    </AuthContext.Provider>
  );
}
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("Missing auth provider");
  return context;
}
