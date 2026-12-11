import crypto from "node:crypto";
import { isIP } from "node:net";

if (typeof window !== "undefined") {
  throw new Error("src/lib/security/requestIp.ts is server-only.");
}

export type IpHeaderSource =
  | "x-vercel-forwarded-for"
  | "x-real-ip"
  | "x-forwarded-for-dev"
  | "unknown";

export type TrustedClientIpInfo = {
  /** Normalized client IP (IPv4 or IPv6 /64 network key) */
  ip: string;
  ipHash: string;
  source: IpHeaderSource;
  isTrusted: boolean;
};

export type IpHashSaltStatus = {
  configured: boolean;
  strong: boolean;
  valid: boolean;
  reason?: "missing_salt" | "weak_salt";
};

export class IpHashSaltConfigError extends Error {
  readonly code = "IP_HASH_SALT_INVALID";
  readonly reason: "missing_salt" | "weak_salt";

  constructor(reason: "missing_salt" | "weak_salt") {
    super(
      reason === "missing_salt"
        ? "MARKTICKR_IP_HASH_SALT must be configured in production."
        : "MARKTICKR_IP_HASH_SALT must be at least 32 characters in production."
    );
    this.name = "IpHashSaltConfigError";
    this.reason = reason;
  }
}

type HeaderReader = {
  get(name: string): string | null;
};

const MIN_SALT_LENGTH = 32;
let warnedWeakSalt = false;

function readHeaders(input: Request | Headers | HeaderReader): HeaderReader {
  if (input instanceof Request) {
    return input.headers;
  }
  return input;
}

function isProductionRuntime(): boolean {
  return process.env.VERCEL === "1" || process.env.NODE_ENV === "production";
}

/**
 * Expands a valid IPv6 address into 8 lowercase 4-hex hextets.
 */
function expandIpv6Hextets(ipv6: string): string[] | null {
  const withoutZone = ipv6.split("%")[0];
  const halves = withoutZone.split("::");
  if (halves.length > 2) return null;

  const parseGroups = (part: string): string[] | null => {
    if (!part) return [];
    const tokens = part.split(":");
    const groups: string[] = [];
    for (const tok of tokens) {
      if (tok.includes(".")) {
        // Embedded IPv4 tail (convert a.b.c.d -> two hextets)
        const octets = tok.split(".").map((n) => Number(n));
        if (
          octets.length !== 4 ||
          octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)
        ) {
          return null;
        }
        const hi = ((octets[0] << 8) | octets[1]).toString(16).padStart(4, "0");
        const lo = ((octets[2] << 8) | octets[3]).toString(16).padStart(4, "0");
        groups.push(hi, lo);
      } else if (/^[0-9a-f]{1,4}$/i.test(tok)) {
        groups.push(tok.toLowerCase().padStart(4, "0"));
      } else {
        return null;
      }
    }
    return groups;
  };

  const left = parseGroups(halves[0] ?? "");
  const right = halves.length === 2 ? parseGroups(halves[1] ?? "") : [];
  if (!left || !right) return null;

  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...Array<string>(missing).fill("0000"), ...right];
}

/**
 * Normalizes IPv4 cleanly and buckets IPv6 addresses to their /64 network prefix
 * so rotating host bits in an IPv6 /64 allocation cannot bypass rate limits.
 */
export function normalizeIpForRateLimit(validIp: string): string {
  const lower = validIp.trim().toLowerCase();
  const v4Mapped = lower.startsWith("::ffff:") ? lower.slice(7) : lower;
  const version = isIP(v4Mapped);

  if (version === 4) {
    return v4Mapped;
  }
  if (version === 6) {
    const hextets = expandIpv6Hextets(v4Mapped);
    if (hextets) {
      return `${hextets.slice(0, 4).join(":")}::/64`;
    }
  }
  return lower;
}

/**
 * Normalizes and validates a candidate IP string from an HTTP header.
 */
function parseValidIp(rawHeader: string | null): string | null {
  if (!rawHeader) return null;
  const firstSegment = rawHeader.split(",")[0]?.trim() || "";
  if (!firstSegment || firstSegment.length > 64) return null;

  // Handle bracketed IPv6 e.g. "[2001:db8::1]:443"
  let candidate = firstSegment;
  if (candidate.startsWith("[")) {
    const endBracket = candidate.indexOf("]");
    if (endBracket === -1) return null;
    candidate = candidate.slice(1, endBracket);
  }

  const stripped = candidate.toLowerCase().startsWith("::ffff:")
    ? candidate.slice(7)
    : candidate.toLowerCase();

  if (isIP(stripped) === 0) return null;
  return normalizeIpForRateLimit(stripped);
}

function getEffectiveIpHashSalt(): string {
  const configured = process.env.MARKTICKR_IP_HASH_SALT?.trim() || "";
  if (configured.length >= MIN_SALT_LENGTH) {
    return configured;
  }

  if (isProductionRuntime()) {
    const reason = configured.length === 0 ? "missing_salt" : "weak_salt";
    if (!warnedWeakSalt) {
      warnedWeakSalt = true;
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          event: "ip_hash_salt_missing_or_weak",
          configured: configured.length > 0,
          reason,
        })
      );
    }
    throw new IpHashSaltConfigError(reason);
  }

  return configured || "marktickr-dev-only-ip-salt";
}

/**
 * Inspects whether a valid MARKTICKR_IP_HASH_SALT is configured without revealing it.
 */
export function getIpHashSaltStatus(): IpHashSaltStatus {
  const configured = process.env.MARKTICKR_IP_HASH_SALT?.trim() || "";
  const strong = configured.length >= MIN_SALT_LENGTH;
  const prod = isProductionRuntime();

  if (prod && !strong) {
    return {
      configured: configured.length > 0,
      strong: false,
      valid: false,
      reason: configured.length === 0 ? "missing_salt" : "weak_salt",
    };
  }

  return {
    configured: configured.length > 0,
    strong,
    valid: true,
    ...(configured.length === 0
      ? { reason: "missing_salt" as const }
      : !strong
        ? { reason: "weak_salt" as const }
        : {}),
  };
}

/**
 * Convenience check for whether the current runtime has a valid IP hash salt.
 */
export function isIpHashSaltValid(): boolean {
  return getIpHashSaltStatus().valid;
}

/**
 * Produces an irreversible 24-character hex identifier for rate-limit keys and telemetry.
 */
export function hashClientIp(normalizedIp: string): string {
  return crypto
    .createHmac("sha256", getEffectiveIpHashSalt())
    .update(normalizedIp)
    .digest("hex")
    .slice(0, 24);
}

/**
 * Extracts client IP safely behind Vercel Edge without trusting client-spoofable headers.
 * Production trusts only `x-vercel-forwarded-for` and `x-real-ip` and normalizes IPv6 to /64.
 */
export function getTrustedClientIp(
  input: Request | Headers | HeaderReader
): TrustedClientIpInfo {
  const headers = readHeaders(input);

  const vercelIp = parseValidIp(headers.get("x-vercel-forwarded-for"));
  if (vercelIp) {
    return {
      ip: vercelIp,
      ipHash: hashClientIp(vercelIp),
      source: "x-vercel-forwarded-for",
      isTrusted: true,
    };
  }

  const realIp = parseValidIp(headers.get("x-real-ip"));
  if (realIp) {
    return {
      ip: realIp,
      ipHash: hashClientIp(realIp),
      source: "x-real-ip",
      isTrusted: true,
    };
  }

  // Only allow x-forwarded-for outside Vercel production for local development/testing.
  if (!isProductionRuntime()) {
    const devForwarded = parseValidIp(headers.get("x-forwarded-for"));
    if (devForwarded) {
      return {
        ip: devForwarded,
        ipHash: hashClientIp(devForwarded),
        source: "x-forwarded-for-dev",
        isTrusted: false,
      };
    }
  }

  return {
    ip: "unknown",
    ipHash: hashClientIp("untrusted-fallback"),
    source: "unknown",
    isTrusted: false,
  };
}

/**
 * Resets salt warnings / volatile state (intended for unit tests).
 */
export function resetIpHashStateForTests(): void {
  warnedWeakSalt = false;
}
