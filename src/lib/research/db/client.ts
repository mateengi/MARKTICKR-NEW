import { neon } from "@neondatabase/serverless";
import { drizzle, type NeonHttpDatabase } from "drizzle-orm/neon-http";
import { researchSchema } from "./schema";

if (typeof window !== "undefined") {
  throw new Error("src/lib/research/db/client.ts is server-only.");
}

export type ResearchDatabase = NeonHttpDatabase<typeof researchSchema>;

export interface DbConfigStatus {
  configured: boolean;
  reason: "ok" | "missing_database_url" | "invalid_database_url";
  message: string;
}

let cachedDb: ResearchDatabase | null = null;
let cachedSignature: string | null = null;

function isValidPostgresUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (
      (parsed.protocol === "postgres:" || parsed.protocol === "postgresql:") &&
      Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

/**
 * Inspects Neon PostgreSQL configuration without ever returning credentials.
 */
export function getDbConfigStatus(): DbConfigStatus {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    return {
      configured: false,
      reason: "missing_database_url",
      message: "DATABASE_URL is not configured for persistent research storage.",
    };
  }
  if (!isValidPostgresUrl(url)) {
    return {
      configured: false,
      reason: "invalid_database_url",
      message: "DATABASE_URL must be a valid postgres:// or postgresql:// URI.",
    };
  }
  return {
    configured: true,
    reason: "ok",
    message: "Neon PostgreSQL connection configured.",
  };
}

/**
 * Returns a lazily cached Drizzle ORM instance over Neon serverless HTTP,
 * or null if DATABASE_URL is missing or invalid.
 */
export function getResearchDb(): ResearchDatabase | null {
  const status = getDbConfigStatus();
  if (!status.configured) {
    cachedDb = null;
    cachedSignature = null;
    return null;
  }

  const url = process.env.DATABASE_URL!.trim();
  if (cachedDb && cachedSignature === url) {
    return cachedDb;
  }

  const sql = neon(url);
  cachedDb = drizzle(sql, { schema: researchSchema });
  cachedSignature = url;
  return cachedDb;
}

export function resetResearchDbForTests(): void {
  cachedDb = null;
  cachedSignature = null;
}
