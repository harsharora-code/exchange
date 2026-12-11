import { getRedis } from "./client";
import { redisKey } from "./streams";
export const marketChannel = () => redisKey("exchange:market-data");
export async function publishMarketMessage(message: unknown) {
  return (await getRedis()).publish(marketChannel(), JSON.stringify(message));
}
export async function subscribeMarketMessages(
  onMessage: (message: any) => void,
  onUnavailable: () => void,
) {
  const client = (await getRedis()).duplicate();
  client.on("error", onUnavailable);
  client.on("end", onUnavailable);
  try {
    await client.connect();
    await client.subscribe(marketChannel(), (raw) => {
      try {
        const message = JSON.parse(raw);
        if (
          message?.version === 1 &&
          [
            "MARKET_SNAPSHOT",
            "MARKET_CLOCK",
            "REFERENCE_TICKER",
            "REFERENCE_CANDLE",
          ].includes(message.type)
        )
          onMessage(message);
      } catch {}
    });
    return client;
  } catch (error) {
    if (client.isOpen) client.destroy();
    throw error;
  }
}
