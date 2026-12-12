import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/lib/research/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL || "postgresql://localhost:5432/marktickr",
  },
  strict: true,
  verbose: true,
});
