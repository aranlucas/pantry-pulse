import { timingSafeEqual } from "node:crypto";
import { parseAccessTokenAuthorization } from "better-auth/oauth2";

const encoder = new TextEncoder();

async function secureEqual(candidate: string, expected: string): Promise<boolean> {
  const [candidateDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(candidate)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);

  return timingSafeEqual(new Uint8Array(candidateDigest), new Uint8Array(expectedDigest));
}

function bearerToken(request: Request): string | null {
  const authorization = parseAccessTokenAuthorization(request.headers.get("Authorization"));

  return authorization?.scheme === "Bearer" && authorization.token !== ""
    ? authorization.token
    : null;
}

export async function hasDeviceAccess(request: Request, env: Cloudflare.Env): Promise<boolean> {
  const candidate = bearerToken(request);

  return Boolean(candidate && env.DEVICE_TOKEN && (await secureEqual(candidate, env.DEVICE_TOKEN)));
}
