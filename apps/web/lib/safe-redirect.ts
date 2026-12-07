export function safeRedirect(value?: string) {
  return value &&
    /^\/(?:markets|portfolio|settings|trade\/[A-Z0-9_]+)$/.test(value)
    ? value
    : "/trade/BTC_USDC";
}
