import { config } from "dotenv";
import { resolve } from "node:path";
import { defineConfig } from "prisma/config";
config({ path: resolve(import.meta.dirname, "../../.env"), quiet: true });
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations", seed: "tsx prisma/seed.ts" },
  // A local-only fallback permits generation/validation before .env is configured.
  // Actual application queries still require DATABASE_URL via getPrisma().
  datasource: {
    url:
      process.env.DATABASE_URL ??
      "postgresql://axiom:axiom_local_dev@127.0.0.1:55432/axiom?schema=public",
  },
});
