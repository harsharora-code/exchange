import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { currentUser } from "@/lib/auth";
import { safeRedirect } from "@/lib/safe-redirect";
export const metadata = { title: "Log in" };
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const next = safeRedirect((await searchParams).next);
  if (await currentUser()) redirect(next);
  return <AuthForm mode="login" next={next} />;
}
