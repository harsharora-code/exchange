"use client";
import { Button } from "@/components/ui/button";
export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="not-found" id="main-content">
      <h1>Let's try that again.</h1>
      <p>We couldn't load this page. Please retry.</p>
      <Button onClick={reset}>Try again</Button>
    </main>
  );
}
