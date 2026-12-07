import { NextResponse, type NextRequest } from "next/server";
import { eventsQuerySchema } from "../schemas/result-schema";
import { getUserEngineEvents } from "../services/result-service";

export async function getEvents(
  request: NextRequest,
  { userId }: { userId: string },
) {
  const query = eventsQuerySchema.parse(
    Object.fromEntries(request.nextUrl.searchParams),
  );
  return NextResponse.json({
    data: await getUserEngineEvents(userId, query.after, query.limit),
  });
}
