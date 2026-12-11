import crypto from "node:crypto";

if (typeof window !== "undefined") {
  throw new Error("src/lib/security/adminAuth.ts is server-only.");
}

export type AdminAuthResult = {
  authenticated: boolean;
  configured: boolean;
  reason?: "missing_config" | "missing_header" | "invalid_token";
};

type HeaderReader = {
  get(name: string): string | null;
};

const MIN_ADMIN_TOKEN_LENGTH = 32;

function readHeaders(input: Request | Headers | HeaderReader): HeaderReader {
  if (input instanceof Request) {
    return input.headers;
  }
  return input;
}

function sha256Digest(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

/**
 * Extracts a candidate admin token from Authorization Bearer or x-marktickr-admin headers.
 */
function extractCandidateToken(headers: HeaderReader): string | null {
  const customHeader = headers.get("x-marktickr-admin")?.trim();
  if (customHeader) return customHeader;

  const authHeader = headers.get("authorization")?.trim();
  if (authHeader && /^bearer\s+/i.test(authHeader)) {
    const bearer = authHeader.replace(/^bearer\s+/i, "").trim();
    if (bearer) return bearer;
  }

  return null;
}

/**
 * Returns whether a strong server-only MARKTICKR_ADMIN_TOKEN (>= 32 chars) is configured.
 * Strictly separate from CRON_SECRET.
 */
export function isAdminConfigured(): boolean {
  const token = process.env.MARKTICKR_ADMIN_TOKEN?.trim() || "";
  return token.length >= MIN_ADMIN_TOKEN_LENGTH;
}

/**
 * Verifies owner/admin authorization using SHA-256 + crypto.timingSafeEqual.
 * Never falls back to CRON_SECRET and never logs token values.
 */
export function verifyAdminRequest(
  input: Request | Headers | HeaderReader
): AdminAuthResult {
  const configuredToken = process.env.MARKTICKR_ADMIN_TOKEN?.trim() || "";
  if (configuredToken.length < MIN_ADMIN_TOKEN_LENGTH) {
    return {
      authenticated: false,
      configured: false,
      reason: "missing_config",
    };
  }

  const candidate = extractCandidateToken(readHeaders(input));
  if (!candidate) {
    return {
      authenticated: false,
      configured: true,
      reason: "missing_header",
    };
  }

  const expectedDigest = sha256Digest(configuredToken);
  const candidateDigest = sha256Digest(candidate);

  if (!crypto.timingSafeEqual(expectedDigest, candidateDigest)) {
    return {
      authenticated: false,
      configured: true,
      reason: "invalid_token",
    };
  }

  return {
    authenticated: true,
    configured: true,
  };
}
