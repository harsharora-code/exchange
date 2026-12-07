import type { PrismaClient } from "./client";

export function validInboxCursor(value: string): boolean {
  return (
    value.length <= 19 &&
    /^(?:0|[1-9]\d*)$/.test(value) &&
    BigInt(value) <= 9223372036854775807n
  );
}

/** Both HTTP and WebSocket readers must bind userId to the authenticated session. */
export async function readUserInbox(
  prisma: PrismaClient,
  userId: string,
  after = "0",
  limit = 50,
) {
  if (
    !validInboxCursor(after) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    throw new Error("Invalid inbox cursor or limit");
  const rows = await prisma.userEngineEvent.findMany({
    where: { userId, id: { gt: BigInt(after) } },
    orderBy: { id: "asc" },
    take: limit + 1,
  });
  const events = rows.slice(0, limit);
  return {
    events,
    nextCursor: events.at(-1)?.id.toString() ?? after,
    hasMore: rows.length > limit,
  };
}
