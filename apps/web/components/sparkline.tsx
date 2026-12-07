export function Sparkline({
  values = [],
  positive = true,
  large = false,
}: {
  values?: string[];
  positive?: boolean;
  large?: boolean;
}) {
  const numbers = values.map(Number).filter(Number.isFinite);
  if (numbers.length < 2)
    return <span className="sparkline-empty muted">—</span>;
  const min = Math.min(...numbers),
    range = Math.max(...numbers) - min;
  const points = numbers
    .map(
      (value, index) =>
        `${(index * 124) / (numbers.length - 1)},${range ? 42 - ((value - min) * 36) / range : 24}`,
    )
    .join(" ");
  return (
    <svg
      className={`sparkline ${large ? "large" : ""}`}
      viewBox="0 0 124 48"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <polyline
        points={points}
        fill="none"
        stroke={positive ? "var(--green)" : "var(--red)"}
        strokeWidth="1.8"
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}
