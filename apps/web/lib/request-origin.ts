/** Host is supplied by the HTTP server; APP_ORIGIN pins the public origin behind a proxy. */
export function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    if (process.env.APP_ORIGIN)
      return origin === new URL(process.env.APP_ORIGIN).origin;
    const actual = new URL(origin);
    return (
      actual.host === request.headers.get("host") &&
      actual.protocol === new URL(request.url).protocol
    );
  } catch {
    return false;
  }
}
