import { createClient } from "redis";
import { config } from "dotenv";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
function createConnection(url: string) {
  return createClient({
    url,
    disableOfflineQueue: true,
    socket: { connectTimeout: 3000, reconnectStrategy: false },
  });
}
type Client = ReturnType<typeof createConnection>;
type RedisState = { client?: Client; connecting?: Promise<Client> };
const globalRedis = globalThis as typeof globalThis & {
  axiomRedis?: RedisState;
};
let environmentLoaded = false;
function loadEnvironment() {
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

/** One lazy, nonblocking producer connection per server process/hot reload. */
export async function getRedis(): Promise<Client> {
  loadEnvironment();
  const state = (globalRedis.axiomRedis ??= {});
  if (state.client?.isReady) return state.client;
  if (state.connecting) return state.connecting;
  const url = process.env.REDIS_URL;
  if (!url)
    throw new Error("REDIS_URL is missing. Configure it in the root .env.");
  const connecting = (async () => {
    if (state.client?.isOpen) state.client.destroy();
    const client = createConnection(url);
    client.on("error", () =>
      console.error("Redis connection error; exchange queues are unavailable."),
    );
    try {
      await client.connect();
      state.client = client;
      return client;
    } catch (error) {
      if (client.isOpen) client.destroy();
      throw error;
    }
  })();
  state.connecting = connecting;
  try {
    return await connecting;
  } finally {
    state.connecting = undefined;
  }
}

/** For standalone scripts/tests; avoid closing after each API request. */
export async function closeRedis() {
  const state = globalRedis.axiomRedis;
  if (!state) return;
  if (state.connecting) await state.connecting.catch(() => undefined);
  if (state.client?.isOpen) await state.client.close();
  delete globalRedis.axiomRedis;
}
