import { getPrisma } from "@repo/db/client";
import { readUserInbox } from "@repo/db/inbox";
import type { UserEngineResult } from "@repo/redis/results";

/** Private inbox only: never return the multi-account EngineEvent payload. */
export async function getUserEngineEvents(
  userId: string,
  after = "0",
  limit = 50,
) {
  const page = await readUserInbox(getPrisma(), userId, after, limit);
  return {
    events: page.events.map((row) => ({
      ...(row.payload as unknown as UserEngineResult),
      cursor: row.id.toString(),
    })),
    nextCursor: page.nextCursor,
    hasMore: page.hasMore,
  };
}
