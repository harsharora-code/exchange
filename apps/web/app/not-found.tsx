import Link from "next/link";
import { Brand } from "@/components/brand";
import { Button } from "@/components/ui/button";
export default function NotFound() {
  return (
    <main id="main-content" className="not-found">
      <Brand />
      <span className="eyebrow">OFF THE CHARTS</span>
      <h1>This page isn't on the market.</h1>
      <p>The page or market you're looking for doesn't exist.</p>
      <Button asChild>
        <Link href="/markets">Explore markets</Link>
      </Button>
    </main>
  );
}
