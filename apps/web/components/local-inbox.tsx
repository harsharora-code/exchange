"use client";
import { useEffect, useState } from "react";
import { Button } from "./ui/button";
export function LocalInbox() {
  const [messages, setMessages] = useState<
    { id: string; subject: string; body: string; createdAt: string }[]
  >([]);
  const [error, setError] = useState("");
  async function refresh() {
    try {
      const response = await fetch("/api/exchange/notifications", {
        cache: "no-store",
      });
      if (!response.ok) throw new Error();
      setMessages((await response.json()).data);
      setError("");
    } catch {
      setError("Unable to load the local inbox.");
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  return (
    <section className="settings-panel panel">
      <div className="settings-panel-heading">
        <h2>Local demo inbox</h2>
        <Button size="sm" variant="secondary" onClick={() => void refresh()}>
          Refresh inbox
        </Button>
      </div>
      <p className="muted settings-note">
        Welcome and trade notifications are delivered here by the local email
        worker. No external email is sent.
      </p>
      {error && <p role="alert">{error}</p>}
      {messages.length ? (
        messages.map((message) => (
          <article
            className="local-email"
            style={{ padding: "16px 0", borderTop: "1px solid var(--border)" }}
            key={message.id}
          >
            <strong>{message.subject}</strong>
            <p>{message.body}</p>
            <small>{new Date(message.createdAt).toLocaleString()}</small>
          </article>
        ))
      ) : (
        <p className="muted">No local notifications yet.</p>
      )}
    </section>
  );
}
