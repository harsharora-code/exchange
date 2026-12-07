"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useEffect, useRef } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  ChartNoAxesCombined,
  ChevronDown,
  CircleHelp,
  Command,
  Globe2,
  LayoutGrid,
  LogOut,
  Moon,
  Search,
  Settings2,
  ShieldCheck,
  Sun,
  Wallet,
  X,
  Menu,
} from "lucide-react";
import { toast } from "sonner";
import { Brand } from "./brand";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "./ui/dialog";
import { AssetIcon } from "./asset-icon";
import { useAuth } from "./providers";
import { marketNumber } from "@/lib/exchange/market-data";
import { useMarketCatalog, MarketFeedStatus } from "./market-data-provider";

export function AppShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const { user, logout } = useAuth();
  const {
    markets,
    status: marketStatus,
    error: marketError,
  } = useMarketCatalog();
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [helpOpen, setHelpOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [light, setLight] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const saved = localStorage.getItem("axiom-theme") === "light";
    setLight(saved);
    document.documentElement.dataset.theme = saved ? "light" : "dark";
    const handle = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setSearchOpen((s) => !s);
      }
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, []);
  function toggleTheme() {
    const next = !light;
    setLight(next);
    document.documentElement.dataset.theme = next ? "light" : "dark";
    localStorage.setItem("axiom-theme", next ? "light" : "dark");
  }
  const nav = [
    { href: "/markets", label: "Markets", icon: LayoutGrid },
    { href: "/trade/BTC_USDC", label: "Trade", icon: ChartNoAxesCombined },
    { href: "/portfolio", label: "Portfolio", icon: Wallet },
  ];
  return (
    <div className="app-shell">
      <header className="topbar">
        <Link href="/" aria-label="Axiom home" className="logo-link">
          <Brand />
        </Link>
        <nav className="desktop-nav" aria-label="Main navigation">
          {nav.map((item) => (
            <Link
              key={item.label}
              href={item.href}
              className={
                path.startsWith(
                  item.href.split("/")[1]
                    ? `/${item.href.split("/")[1]}`
                    : item.href,
                )
                  ? "active"
                  : ""
              }
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <button
          className="global-search"
          aria-label="Search markets"
          onClick={() => setSearchOpen(true)}
        >
          <Search size={16} />
          <span>Search markets</span>
          <kbd>
            <Command size={11} /> K
          </kbd>
        </button>
        <div className="header-actions">
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Switch to ${light ? "dark" : "light"} theme`}
            onClick={toggleTheme}
          >
            {light ? <Moon /> : <Sun />}
          </Button>
          {user ? (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button className="user-trigger" aria-label="Account menu">
                  <span>{user.name.charAt(0).toUpperCase()}</span>
                  <ChevronDown size={13} />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  className="dropdown-menu"
                  sideOffset={12}
                  align="end"
                >
                  <div className="dropdown-user">
                    <strong>{user.name}</strong>
                    <small>{user.email}</small>
                  </div>
                  <DropdownMenu.Separator className="dropdown-separator" />
                  <DropdownMenu.Item
                    className="dropdown-item"
                    onSelect={() => router.push("/portfolio")}
                  >
                    <Wallet size={15} />
                    Portfolio
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    className="dropdown-item"
                    onSelect={() => router.push("/settings")}
                  >
                    <Settings2 size={15} />
                    Account settings
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator className="dropdown-separator" />
                  <DropdownMenu.Item
                    className="dropdown-item"
                    onSelect={() =>
                      void logout().catch((e) => toast.error(e.message))
                    }
                  >
                    <LogOut size={15} />
                    Log out
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          ) : (
            <>
              <Button asChild variant="ghost" className="login-nav">
                <Link href="/login">Log in</Link>
              </Button>
              <Button asChild size="sm" className="signup-nav">
                <Link href="/signup">Sign up</Link>
              </Button>
            </>
          )}
          <Button
            className="mobile-menu-button"
            variant="ghost"
            size="icon"
            aria-label="Toggle navigation"
            onClick={() => setMobileOpen(!mobileOpen)}
          >
            {mobileOpen ? <X /> : <Menu />}
          </Button>
        </div>
      </header>
      {mobileOpen && (
        <nav className="mobile-nav" aria-label="Mobile navigation">
          {nav.map((item) => (
            <Link
              key={item.label}
              href={item.href}
              onClick={() => setMobileOpen(false)}
            >
              <item.icon size={18} />
              {item.label}
            </Link>
          ))}
          <Link href="/settings" onClick={() => setMobileOpen(false)}>
            <Settings2 size={18} />
            Settings
          </Link>
        </nav>
      )}
      <aside className="side-rail" aria-label="Quick navigation">
        <div>
          {nav.map((item) => (
            <Link
              key={item.label}
              title={item.label}
              href={item.href}
              className={
                path.startsWith(`/${item.href.split("/")[1]}`) ? "selected" : ""
              }
            >
              <item.icon size={21} />
              <span>{item.label}</span>
            </Link>
          ))}
        </div>
        <div>
          <Link
            href="/settings"
            title="Settings"
            className={path === "/settings" ? "selected" : ""}
          >
            <Settings2 size={20} />
            <span>Settings</span>
          </Link>
          <button onClick={() => setHelpOpen(true)} title="Help">
            <CircleHelp size={20} />
            <span>Support</span>
          </button>
        </div>
      </aside>
      <main id="main-content" className="app-content">
        {children}
      </main>
      <footer className="statusbar">
        <span className="preview-status">
          <span />
          Preview environment
        </span>
        <span className="status-message">A clear view of your next move.</span>
        <div>
          <MarketFeedStatus status={marketStatus} error={marketError} />
          <span className="footer-language">
            <Globe2 size={12} />
            English
          </span>
        </div>
      </footer>
      <Dialog open={searchOpen} onOpenChange={setSearchOpen}>
        <DialogContent className="search-dialog">
          <DialogTitle className="dialog-title">Find a market</DialogTitle>
          <DialogDescription className="dialog-description">
            Explore spot markets on Axiom.
          </DialogDescription>
          <div className="search-input-wrap">
            <Search size={17} />
            <Input
              ref={searchRef}
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name or symbol"
              aria-label="Search markets"
            />
          </div>
          <div className="search-results">
            {markets
              .filter((m) =>
                `${m.symbol} ${m.name}`
                  .toLowerCase()
                  .includes(search.toLowerCase()),
              )
              .map((m) => (
                <button
                  key={m.id}
                  onClick={() => {
                    setSearchOpen(false);
                    router.push(`/trade/${m.id}`);
                  }}
                >
                  <AssetIcon market={m} small />
                  <span>
                    <strong>
                      {m.symbol}
                      <small>/ USDC</small>
                    </strong>
                    <small>{m.name}</small>
                  </span>
                  <span className="search-price">
                    {marketNumber(
                      m.ticker?.lastPrice,
                      m.ticker?.priceIncrement,
                    )}{" "}
                    USDC
                  </span>
                </button>
              ))}
            {!markets.some((m) =>
              `${m.symbol} ${m.name}`
                .toLowerCase()
                .includes(search.toLowerCase()),
            ) && <p className="muted empty-search">No markets found.</p>}
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={helpOpen} onOpenChange={setHelpOpen}>
        <DialogContent>
          <span className="dialog-icon">
            <ShieldCheck />
          </span>
          <DialogTitle className="dialog-title">Welcome to Axiom</DialogTitle>
          <DialogDescription className="dialog-description">
            Explore markets, customize your watchlist, and manage your account.
            Market data reflects trades and resting orders on this exchange.
            Demo funds are for practice and have no cash value.
          </DialogDescription>
          <div className="help-links">
            <Link href="/markets" onClick={() => setHelpOpen(false)}>
              Explore markets
            </Link>
            <Link href="/settings" onClick={() => setHelpOpen(false)}>
              Account settings
            </Link>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
