import { redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { SettingsView } from "@/components/settings-view";
export const metadata = { title: "Account settings" };
export default async function SettingsPage() {
  if (!(await currentUser())) redirect("/login?next=/settings");
  return <SettingsView />;
}
