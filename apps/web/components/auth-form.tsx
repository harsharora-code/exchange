"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  Check,
  Eye,
  EyeOff,
  LoaderCircle,
  LockKeyhole,
  ShieldCheck,
} from "lucide-react";
import { Brand, BrandMark } from "./brand";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { useAuth } from "./providers";
export function AuthForm({
  mode,
  next,
}: {
  mode: "login" | "signup";
  next: string;
}) {
  const signup = mode === "signup";
  const router = useRouter();
  const { setUser } = useAuth();
  const [showPassword, setShowPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPending(true);
    setError("");
    const fields = new FormData(e.currentTarget);
    try {
      const res = await fetch(`/api/auth/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(fields)),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      setUser(body.user);
      router.push(next);
      router.refresh();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Something went wrong. Please try again.",
      );
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="auth-page">
      <header className="auth-header">
        <Link href="/markets" aria-label="Axiom home">
          <Brand />
        </Link>
        <span>
          {signup ? "Already have an account?" : "New to Axiom?"}
          <Button asChild variant="outline" size="sm">
            <Link
              href={`/${signup ? "login" : "signup"}?next=${encodeURIComponent(next)}`}
            >
              {signup ? "Log in" : "Sign up"}
            </Link>
          </Button>
        </span>
      </header>
      <main className="auth-main" id="main-content">
        <section className="auth-story">
          <span className="auth-eyebrow">YOUR MARKET. YOUR MOVE.</span>
          <h1>
            A clearer view.
            <br />A better way
            <br />
            to <span>trade.</span>
          </h1>
          <p>
            Your next chapter in digital assets
            <br />
            starts with a single account.
          </p>
          <div className="auth-art" aria-hidden="true">
            <div className="art-orbit orbit-one" />
            <div className="art-orbit orbit-two" />
            <div className="art-orbit orbit-three" />
            <div className="art-center">
              <BrandMark />
            </div>
            <span className="floating-coin coin-btc">₿</span>
            <span className="floating-coin coin-eth">Ξ</span>
            <span className="floating-coin coin-sol">≋</span>
            <div className="art-price">
              <span>Bitcoin</span>
              <strong>
                97,432.80 <small>+2.84%</small>
              </strong>
              <svg viewBox="0 0 150 35">
                <path
                  d="M0 30L15 25L25 28L40 15L50 19L65 10L75 17L90 9L105 12L120 2L132 7L150 0"
                  fill="none"
                  stroke="#30bf91"
                  strokeWidth="2"
                />
              </svg>
            </div>
          </div>
          <div className="auth-story-footer">
            <ShieldCheck size={18} />
            <span>Built with clarity. Designed for you.</span>
          </div>
        </section>
        <section className="auth-form-section">
          <div className="auth-card">
            <div className="auth-card-mark">
              <BrandMark />
            </div>
            <h2>{signup ? "Create your account" : "Welcome back"}</h2>
            <p>
              {signup
                ? "Your next opportunity is one account away."
                : "Log in to your Axiom account."}
            </p>
            <form onSubmit={submit}>
              {signup && (
                <label htmlFor="name">
                  Name
                  <Input
                    id="name"
                    name="name"
                    placeholder="Your name"
                    autoComplete="name"
                    required
                    minLength={2}
                    maxLength={60}
                  />
                </label>
              )}
              <label htmlFor="email">
                Email
                <Input
                  id="email"
                  name="email"
                  type="email"
                  placeholder="you@example.com"
                  autoComplete="email"
                  required
                  maxLength={254}
                />
              </label>
              <label htmlFor="password">
                Password
                <div className="password-field">
                  <Input
                    id="password"
                    name="password"
                    type={showPassword ? "text" : "password"}
                    placeholder={
                      signup
                        ? "Create a strong password"
                        : "Enter your password"
                    }
                    autoComplete={signup ? "new-password" : "current-password"}
                    required
                    minLength={signup ? 10 : 1}
                    maxLength={128}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    aria-label={
                      showPassword ? "Hide password" : "Show password"
                    }
                    onClick={() => setShowPassword(!showPassword)}
                  >
                    {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
              </label>
              {signup && (
                <div
                  className={`password-hint ${password.length >= 10 ? "positive" : ""}`}
                >
                  <Check size={13} />
                  At least 10 characters
                </div>
              )}
              {error && (
                <div role="alert" className="form-error">
                  {error}
                </div>
              )}
              <Button
                size="lg"
                className="auth-submit"
                type="submit"
                disabled={pending}
              >
                {pending && <LoaderCircle className="spin" />}
                {pending
                  ? signup
                    ? "Creating account…"
                    : "Logging in…"
                  : signup
                    ? "Create account"
                    : "Log in"}
              </Button>
            </form>
            <div className="auth-switch">
              {signup ? "Already have an account?" : "Don't have an account?"}{" "}
              <Link
                href={`/${signup ? "login" : "signup"}?next=${encodeURIComponent(next)}`}
              >
                {signup ? "Log in" : "Sign up"}
              </Link>
            </div>
            <div className="auth-security">
              <LockKeyhole size={13} />
              <span>Your credentials stay private.</span>
            </div>
          </div>
          <Link href="/markets" className="explore-link">
            Explore markets first
          </Link>
        </section>
      </main>
      <footer className="auth-footer">
        <span>© {new Date().getFullYear()} Axiom Exchange</span>
        <span>Made for your next move.</span>
      </footer>
    </div>
  );
}
