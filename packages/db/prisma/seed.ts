import { getPrisma } from "../src/client";
const prisma = getPrisma();
// These are starter exchange rules, not blockchain/network specifications.
const assets = [
  { code: "USDC", name: "USD Coin", decimals: 6 },
  { code: "BTC", name: "Bitcoin", decimals: 8 },
  { code: "ETH", name: "Ethereum", decimals: 18 },
  { code: "SOL", name: "Solana", decimals: 9 },
  { code: "SUI", name: "Sui", decimals: 8 },
  { code: "AVAX", name: "Avalanche", decimals: 8 },
  { code: "LINK", name: "Chainlink", decimals: 8 },
  { code: "DOGE", name: "Dogecoin", decimals: 8 },
  { code: "HYPE", name: "Hyperliquid", decimals: 8 },
];
try {
  await prisma.$transaction(async (tx) => {
    for (const asset of assets)
      await tx.asset.upsert({
        where: { code: asset.code },
        update: {},
        create: asset,
      });
    for (const asset of assets.filter((asset) => asset.code !== "USDC")) {
      const id = `${asset.code}_USDC`;
      await tx.market.upsert({
        where: { id },
        update: {},
        create: {
          id,
          baseAssetCode: asset.code,
          quoteAssetCode: "USDC",
          priceIncrement: asset.code === "DOGE" ? "0.0001" : "0.01",
          quantityIncrement: "0.000001",
          minOrderValue: "5",
        },
      });
    }
  });
  console.log(
    "Seeded assets and markets. No customer funds or orders were created.",
  );
} finally {
  await prisma.$disconnect();
}
