import { existsSync, copyFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { config } from "dotenv";
import { getRedis, closeRedis } from "../packages/redis/src/client";
const root = resolve(import.meta.dirname, "..");
if (!existsSync(resolve(root, ".env")))
  copyFileSync(resolve(root, ".env.example"), resolve(root, ".env"));
config({ path: resolve(root, ".env"), quiet: true });
for (const name of ["DATABASE_URL", "REDIS_URL"])
  if (
    !["localhost", "127.0.0.1"].includes(
      new URL(process.env[name] ?? "").hostname,
    )
  )
    throw new Error("Demo setup only targets loopback PostgreSQL/Redis.");
if (process.env.DEMO_FUNDING_ENABLED !== "true")
  throw new Error(
    "Set DEMO_FUNDING_ENABLED=true in the dedicated local demo .env.",
  );
function run(command: string, args: string[]) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.status !== 0)
    throw new Error(`${command} ${args.join(" ")} failed`);
}
run("docker", ["compose", "up", "-d", "--wait", "postgres", "redis"]);
for (const script of ["db:generate", "db:deploy", "db:seed"])
  run("bun", ["run", script]);
const redis = await getRedis();
try {
  // Preserve legacy queue contents for inspection; never delete existing data.
  if ((await redis.type("exchange:orders")) === "list") {
    const backup = `exchange:orders:legacy-list:${Date.now()}`;
    await redis.rename("exchange:orders", backup);
    console.log(
      `Preserved the previous list as ${backup}; new orders use Streams.`,
    );
  }
  if (
    (await redis.type("exchange:engine:results")) === "stream" &&
    (await redis.type("exchange:trades")) === "none"
  ) {
    await redis.rename("exchange:engine:results", "exchange:trades");
    console.log(
      "Preserved existing result history/groups under exchange:trades.",
    );
  }
} finally {
  await closeRedis();
}
console.log(
  "Local demo ready. Run bun run dev:exchange. Existing accounts are retained; sign in again for a Redis session.",
);
