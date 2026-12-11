if (typeof window !== "undefined") {
  throw new Error("src/lib/upstox/config.ts is server-only.");
}

export type UpstoxConfigReason =
  | "ok"
  | "disabled_in_production"
  | "private_flag_disabled"
  | "missing_analytics_token";

export type UpstoxConfigStatus = {
  enabled: boolean;
  isProduction: boolean;
  isDevelopment: boolean;
  privateFlagEnabled: boolean;
  tokenConfigured: boolean;
  reason: UpstoxConfigReason;
};

let lastRuntimeStatus = "not_checked";

/**
 * Returns true if the server is running in production or any Vercel deployment environment.
 * Upstox is strictly forbidden in production and public deployments.
 */
export function isProductionEnvironment(): boolean {
  return (
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL === "1" ||
    process.env.VERCEL_ENV === "production" ||
    process.env.VERCEL_ENV === "preview"
  );
}

/**
 * Validates private local-development mode, explicit opt-in flag, and Analytics Token presence.
 * Fails closed in production even if credentials and flags are set.
 */
export function getUpstoxConfigStatus(): UpstoxConfigStatus {
  const isProduction = isProductionEnvironment();
  const isDevelopment = process.env.NODE_ENV === "development";
  const privateFlagEnabled =
    process.env.UPSTOX_PRIVATE_MODE?.trim().toLowerCase() === "true";
  const token = process.env.UPSTOX_ANALYTICS_TOKEN?.trim() || "";
  const tokenConfigured = token.length > 0;

  if (isProduction) {
    return {
      enabled: false,
      isProduction: true,
      isDevelopment: false,
      privateFlagEnabled,
      tokenConfigured,
      reason: "disabled_in_production",
    };
  }

  if (!isDevelopment || !privateFlagEnabled) {
    return {
      enabled: false,
      isProduction: false,
      isDevelopment,
      privateFlagEnabled,
      tokenConfigured,
      reason: "private_flag_disabled",
    };
  }

  if (!tokenConfigured) {
    return {
      enabled: false,
      isProduction: false,
      isDevelopment: true,
      privateFlagEnabled: true,
      tokenConfigured: false,
      reason: "missing_analytics_token",
    };
  }

  return {
    enabled: true,
    isProduction: false,
    isDevelopment: true,
    privateFlagEnabled: true,
    tokenConfigured: true,
    reason: "ok",
  };
}

/**
 * Returns true ONLY when in local development with UPSTOX_PRIVATE_MODE=true and UPSTOX_ANALYTICS_TOKEN configured.
 */
export function isUpstoxPrivateModeEnabled(): boolean {
  return getUpstoxConfigStatus().enabled;
}

/**
 * Retrieves the Upstox Analytics Token strictly when private local mode passes; otherwise returns null.
 * Never returns or logs partial token fragments.
 */
export function getUpstoxAnalyticsToken(): string | null {
  const status = getUpstoxConfigStatus();
  if (!status.enabled) {
    return null;
  }
  return process.env.UPSTOX_ANALYTICS_TOKEN?.trim() || null;
}

export function setLastUpstoxStatus(status: string): void {
  lastRuntimeStatus = status;
}

export function getLastUpstoxStatus(): string {
  const cfg = getUpstoxConfigStatus();
  if (!cfg.enabled) {
    return cfg.reason;
  }
  return lastRuntimeStatus;
}

export function resetUpstoxConfigStateForTests(): void {
  lastRuntimeStatus = "not_checked";
}
