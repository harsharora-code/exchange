import type { PrismaClient } from "@repo/db/client";
import {
  ENGINE_RESULT_STREAM,
  ensureResultGroup,
  readEngineResultEntries,
  claimEngineResultEntries,
  acknowledgeEngineResults,
  deadLetterEngineResult,
  type RawResultEntry,
} from "@repo/redis/results";
import { decodeResult, InvalidResult } from "./protocol";
import { handleEngineResult } from "./handler";

export const RESULT_CONSUMER_GROUP = "exchange:user-events:v1";
export class MissingResultHistory extends Error {}
export function createResultConsumer(options: {
  prisma: PrismaClient;
  consumer: string;
  stream?: string;
  group?: string;
  claimIdleMs?: number;
  handler?: typeof handleEngineResult;
  shouldStop?: () => boolean;
}) {
  const stream = options.stream ?? ENGINE_RESULT_STREAM;
  const group = options.group ?? RESULT_CONSUMER_GROUP;
  const deadStream = `${stream}:dead:${group}`;
  let cursor = "0-0";
  let initialized = false;
  return {
    stream,
    group,
    deadStream,
    async poll() {
      const counts = {
        handled: 0,
        duplicates: 0,
        retried: 0,
        deadLettered: 0,
        recovered: 0,
      };
      async function process(entry: RawResultEntry) {
        try {
          const result = decodeResult(entry);
          const applied = await (options.handler ?? handleEngineResult)(
            options.prisma,
            group,
            result,
          );
          await acknowledgeEngineResults(group, [entry.id], stream);
          if (applied) counts.handled++;
          else counts.duplicates++;
        } catch (error) {
          if (!(error instanceof InvalidResult)) {
            counts.retried++;
            return;
          }
          await deadLetterEngineResult(
            group,
            entry,
            error.message,
            stream,
            deadStream,
          );
          counts.deadLettered++;
        }
      }
      try {
        if (!initialized) {
          await ensureResultGroup(group, stream);
          initialized = true;
        }
        const recovered = await claimEngineResultEntries(
          group,
          options.consumer,
          options.claimIdleMs ?? 30000,
          cursor,
          stream,
        );
        cursor = recovered.nextId;
        if (recovered.deletedIds.length)
          throw new MissingResultHistory(
            "Pending result payloads were deleted; restore retained history before continuing",
          );
        counts.recovered = recovered.messages.length;
        for (const entry of recovered.messages) {
          if (options.shouldStop?.()) break;
          await process(entry);
        }
        if (options.shouldStop?.()) return counts;
        for (const entry of await readEngineResultEntries(
          group,
          options.consumer,
          { stream, count: 50 },
        )) {
          if (options.shouldStop?.()) break;
          await process(entry);
        }
        return counts;
      } catch (error) {
        initialized = false;
        throw error;
      }
    },
  };
}
