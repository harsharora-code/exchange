import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { config } from "dotenv";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, Prisma } from "./generated/prisma/client";

const globalDatabase = globalThis as typeof globalThis & {
  axiomPrisma?: PrismaClient;
};
let environmentLoaded = false;
export function loadEnvironment() {
  if (environmentLoaded) return;
  let directory = process.cwd();
  while (!existsSync(resolve(directory, "turbo.json"))) {
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  config({ path: resolve(directory, ".env"), quiet: true });
  environmentLoaded = true;
}

/** Lazy initialization lets the UI build and auth work before Postgres is configured. */
export function getPrisma(): PrismaClient {
  if (globalDatabase.axiomPrisma) return globalDatabase.axiomPrisma;
  loadEnvironment();
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString)
    throw new Error(
      "DATABASE_URL is missing. Copy the root .env.example to .env and configure PostgreSQL.",
    );
  globalDatabase.axiomPrisma = createDatabaseClient(connectionString);
  return globalDatabase.axiomPrisma;
}

/** Separate clients support isolated schemas for integration tests and tools. */
export function createDatabaseClient(connectionString: string): PrismaClient {
  const schema =
    new URL(connectionString).searchParams.get("schema") ?? "public";
  if (!/^[a-z_][a-z0-9_]*$/.test(schema))
    throw new Error("Use a lowercase PostgreSQL schema identifier.");
  const adapter = new PrismaPg(
    {
      connectionString,
      // Prisma qualifies ORM tables; raw locking/aggregation SQL needs this too.
      options: `-c search_path=${schema}`,
      max: 10,
      connectionTimeoutMillis: 5000,
    },
    { schema },
  );
  return new PrismaClient({ adapter });
}

/** Create a trading identity using an ID obtained from the authenticated session. */
export function ensureTradingUser(
  userId: string,
  transaction?: Prisma.TransactionClient,
) {
  const database = transaction ?? getPrisma();
  return database.tradingUser.upsert({
    where: { id: userId },
    update: {},
    create: { id: userId },
  });
}
export { Prisma };
export type { PrismaClient };
