import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  claimDemoFunds,
  getDemoFundingStatus,
} from "../services/demo-funding-service";
import { readJson } from "../utils/read-json";

export async function getDemoFunding(
  _request: NextRequest,
  { userId }: { userId: string },
) {
  return NextResponse.json({ data: await getDemoFundingStatus(userId) });
}

export async function fundDemoAccount(
  request: NextRequest,
  { userId }: { userId: string },
) {
  z.strictObject({}).parse(await readJson(request));
  const result = await claimDemoFunds(userId);
  return NextResponse.json(
    { data: result },
    { status: result.alreadyClaimed ? 200 : 201 },
  );
}
