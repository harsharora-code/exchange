"use client";
import { LocalInbox } from "./local-inbox";
import { useState } from "react";
import {
  Check,
  LoaderCircle,
  LogOut,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "./providers";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
export function SettingsView() {
  const { user, setUser, logout } = useAuth();
  const [name, setName] = useState(user?.name ?? "");
  const [pending, setPending] = useState(false);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setPending(true);
    try {
      const res = await fetch("/api/auth/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      setUser(body.user);
      toast.success("Profile updated");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Unable to save profile.");
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="settings-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">MAKE YOURSELF AT HOME</span>
          <h1>Account settings.</h1>
          <p>Your profile, all in one place.</p>
        </div>
      </div>
      <div className="settings-grid">
        <section className="settings-panel panel">
          <div className="settings-panel-heading">
            <UserRound size={20} />
            <h2>Profile</h2>
          </div>
          <div className="settings-avatar">
            {user?.name.charAt(0).toUpperCase()}
          </div>
          <form onSubmit={save}>
            <label htmlFor="profile-name">
              Display name
              <Input
                id="profile-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                minLength={2}
                maxLength={60}
              />
            </label>
            <label htmlFor="profile-email">
              Email address
              <Input
                id="profile-email"
                type="email"
                value={user?.email ?? ""}
                readOnly
              />
            </label>
            <p className="muted settings-note">
              Your email is used to sign in to your account.
            </p>
            <Button type="submit" disabled={pending || name === user?.name}>
              {pending ? <LoaderCircle className="spin" /> : <Check />}Save
              changes
            </Button>
          </form>
        </section>
        <section className="settings-panel panel">
          <div className="settings-panel-heading">
            <ShieldCheck size={20} />
            <h2>Account security</h2>
          </div>
          <div className="security-detail">
            <span className="security-check">
              <Check size={16} />
            </span>
            <div>
              <strong>Password protected</strong>
              <p>Your password is hashed before it is stored.</p>
            </div>
          </div>
          <div className="security-detail">
            <span className="security-check">
              <Check size={16} />
            </span>
            <div>
              <strong>Private server session</strong>
              <p>
                Your sign-in token uses an HttpOnly cookie. Server sessions are
                stored in Redis and expire after 7 days.
              </p>
            </div>
          </div>
          <div className="settings-divider" />
          <div className="settings-member">
            <span>Member since</span>
            <strong>
              {user &&
                new Date(user.createdAt).toLocaleDateString("en-US", {
                  month: "long",
                  day: "numeric",
                  year: "numeric",
                })}
            </strong>
          </div>
          <Button
            variant="outline"
            onClick={() => void logout().catch((e) => toast.error(e.message))}
          >
            <LogOut />
            Log out
          </Button>
        </section>
        <LocalInbox />
      </div>
    </div>
  );
}
