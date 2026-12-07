import { NextResponse } from "next/server";
import { withExchangeAuth } from "@/server/utils/api-handler";
import { getPrisma } from "@repo/db/client";
export const runtime = "nodejs";
export const GET = withExchangeAuth(async (_request, { userId }) =>
  NextResponse.json({
    data: await getPrisma().localEmail.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { id: true, subject: true, body: true, createdAt: true },
    }),
  }),
);
