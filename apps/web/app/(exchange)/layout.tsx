import { AppShell } from "@/components/app-shell";
export default function ExchangeLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <AppShell>{children}</AppShell>;
}
