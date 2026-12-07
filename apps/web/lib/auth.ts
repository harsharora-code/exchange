import { cookies } from "next/headers";
import { sessionUser, SESSION_COOKIE } from "./auth-store";
export { SESSION_COOKIE };
export async function currentUser() {
  return sessionUser((await cookies()).get(SESSION_COOKIE)?.value);
}
export { sameOrigin } from "./request-origin";
