import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  authenticate,
  createSession,
  createUser,
  deleteSession,
  rateLimit,
  updateName,
} from "@/lib/auth-store";
import { currentUser, sameOrigin, SESSION_COOKIE } from "@/lib/auth";
import { enqueueLocalEmail } from "@repo/jobs/queues";
export const runtime = "nodejs";
const credentials = z.object({
  email: z
    .email()
    .max(254)
    .transform((s) => s.toLowerCase()),
  password: z.string().min(1).max(128),
});
const signup = credentials.extend({
  password: z
    .string()
    .min(10, "Use at least 10 characters for your password.")
    .max(128),
  name: z.string().trim().min(2).max(60),
});
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ action: string }> },
) {
  if ((await params).action !== "session")
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(
    { user: await currentUser() },
    { headers: { "Cache-Control": "no-store" } },
  );
}
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ action: string }> },
) {
  if (!sameOrigin(req))
    return NextResponse.json(
      { error: "Invalid request origin." },
      { status: 403 },
    );
  const { action } = await params;
  try {
    if (action === "logout") {
      const token = req.cookies.get(SESSION_COOKIE)?.value;
      if (token) await deleteSession(token);
      const res = NextResponse.json({ ok: true });
      res.cookies.set(SESSION_COOKIE, "", {
        path: "/",
        maxAge: 0,
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
      });
      return res;
    }
    if (action === "profile") {
      const user = await currentUser();
      if (!user)
        return NextResponse.json({ error: "Please log in." }, { status: 401 });
      const { name } = z
        .object({ name: z.string().trim().min(2).max(60) })
        .parse(await req.json());
      updateName(user.id, name);
      return NextResponse.json({ user: { ...user, name } });
    }
    if (!["signup", "login"].includes(action))
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    const body = await req.json();
    const data = (action === "signup" ? signup : credentials).parse(body);
    // Account-keyed throttling deliberately does not trust arbitrary forwarded IP headers.
    if (
      !rateLimit(`${action}:${data.email}`) ||
      !rateLimit(`${action}:global`, 100)
    )
      return NextResponse.json(
        { error: "Too many attempts. Try again in 15 minutes." },
        { status: 429 },
      );
    const user =
      action === "signup"
        ? await createUser(data.email, data.password, signup.parse(body).name)
        : await authenticate(data.email, data.password);
    if (!user)
      return NextResponse.json(
        { error: "Email or password is incorrect." },
        { status: 401 },
      );
    const session = await createSession(user.id);
    if (action === "signup") {
      try {
        await enqueueLocalEmail({
          key: `welcome-${user.id}`,
          userId: user.id,
          subject: "Welcome to Axiom",
          body: "Your local demo account is ready. Add practice funds from your portfolio to test trading. No real funds are involved.",
        });
      } catch {
        console.warn("Local welcome email could not be queued.");
      }
    }
    const res = NextResponse.json(
      { user },
      { status: action === "signup" ? 201 : 200 },
    );
    res.cookies.set(SESSION_COOKIE, session.token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      expires: new Date(session.expiresAt),
    });
    return res;
  } catch (error) {
    if (error instanceof z.ZodError)
      return NextResponse.json(
        { error: error.issues[0]?.message ?? "Check your details." },
        { status: 400 },
      );
    if (error instanceof SyntaxError)
      return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    if (error instanceof Error && error.message.includes("already exists"))
      return NextResponse.json({ error: error.message }, { status: 409 });
    console.error("Authentication request failed", error);
    return NextResponse.json(
      { error: "Unable to complete this request. Please try again." },
      { status: 500 },
    );
  }
}
