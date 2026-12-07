import { getPrisma, loadEnvironment } from "@repo/db/client";
import { closeAuthStore } from "@repo/auth/store";
import { startDeliveryServer } from "./server";

loadEnvironment();
const prisma = getPrisma();
const port = Number(process.env.WEBSOCKET_PORT ?? 3001);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("WEBSOCKET_PORT must be between 1 and 65535");
const origins = process.env.APP_ORIGIN
  ? [new URL(process.env.APP_ORIGIN).origin]
  : ["http://localhost:3000", "http://127.0.0.1:3000"];
const server = await startDeliveryServer({
  prisma,
  port,
  host: process.env.WEBSOCKET_HOST ?? "127.0.0.1",
  origins,
});
console.log(
  `WebSocket delivery listening on port ${server.port}: private /ws, public /market-data`,
);
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await server.close();
  await prisma.$disconnect();
  await closeAuthStore();
  console.log("WebSocket delivery stopped.");
}
process.once("SIGINT", () => {
  void stop();
});
process.once("SIGTERM", () => {
  void stop();
});
