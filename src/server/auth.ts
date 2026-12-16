import { timingSafeEqual } from "node:crypto";

const encoder = new TextEncoder();

async function secureEqual(candidate: string, expected: string): Promise<boolean> {
  const [candidateDigest, expectedDigest] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(candidate)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);

  return timingSafeEqual(new Uint8Array(candidateDigest), new Uint8Array(expectedDigest));
}

function bearerToken(request: Request): string | null {
  const authorization = request.headers.get("Authorization");

  if (!authorization) {
    return null;
  }

  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());

  const token = match?.[1]?.trim();

  return token === undefined || token === "" ? null : token;
}

export async function hasDeviceAccess(request: Request, env: Cloudflare.Env): Promise<boolean> {
  const candidate = bearerToken(request);

  return Boolean(candidate && env.DEVICE_TOKEN && (await secureEqual(candidate, env.DEVICE_TOKEN)));
}
