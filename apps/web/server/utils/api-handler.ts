import { NextRequest, NextResponse } from "next/server";
import { ZodError } from "zod";
import { currentUser, sameOrigin } from "@/lib/auth";
import { HttpError } from "./http-error";

type Context<Params> = { userId: string; params: Params };
type Handler<Params> = (
  request: NextRequest,
  context: Context<Params>,
) => Promise<NextResponse>;

/** Shared authentication, origin checks and error handling for the Next.js routes. */
export function withExchangeAuth<
  Params extends Record<string, string> = Record<string, string>,
>(handler: Handler<Params>) {
  return async (request: NextRequest, context: { params: Promise<Params> }) => {
    try {
      if (
        !["GET", "HEAD", "OPTIONS"].includes(request.method) &&
        !sameOrigin(request)
      )
        throw new HttpError(403, "Invalid request origin.", "INVALID_ORIGIN");
      const user = await currentUser();
      if (!user) throw new HttpError(401, "Please log in.", "UNAUTHENTICATED");
      const response = await handler(request, {
        userId: user.id,
        params: await context.params,
      });
      response.headers.set("Cache-Control", "no-store");
      return response;
    } catch (error) {
      let status = 500;
      let body: { error: string; code?: string } = {
        error: "Unable to process this request.",
      };
      if (error instanceof HttpError) {
        status = error.status;
        body = {
          error: error.message,
          ...(error.code ? { code: error.code } : {}),
        };
      } else if (error instanceof ZodError) {
        status = 400;
        body = {
          error: error.issues[0]?.message ?? "Invalid request.",
          code: "VALIDATION_ERROR",
        };
      } else if (error instanceof SyntaxError) {
        status = 400;
        body = { error: "Invalid JSON body." };
      } else console.error("Exchange API request failed", error);
      return NextResponse.json(body, {
        status,
        headers: { "Cache-Control": "no-store" },
      });
    }
  };
}
