import { cn } from "@/lib/utils";
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      className={cn("brand-mark", className)}
      width="30"
      height="30"
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
    >
      <path d="M12.5 3H21L29 17H20.5L12.5 3Z" fill="currentColor" />
      <path d="M11 7L3 21L7.2 28.3L15.2 14.3L11 7Z" fill="currentColor" />
      <path d="M11 29H27L31 22H15L11 29Z" fill="currentColor" />
    </svg>
  );
}
export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <span className="brand">
      <BrandMark />
      {!compact && (
        <span>
          axiom<span className="brand-dot">.</span>
        </span>
      )}
    </span>
  );
}
