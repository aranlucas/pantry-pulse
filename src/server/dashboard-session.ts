import { parseCookie, stringifySetCookie } from "cookie";
import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";

const tabIdSchema = z.uuidv4();
const encoder = new TextEncoder();
const audience = "pantry-pulse-dashboard";
const cookieOptions = { httpOnly: true, secure: true, sameSite: "strict", path: "/" } as const;

function cookieName(tabId: string): string {
  return `__Host-pantry-${tabId}`;
}

export function requestTabId(request: Request): string | undefined {
  return tabIdSchema.safeParse(request.headers.get("X-Pantry-Tab")).data;
}

export async function createDashboardSession(adminToken: string) {
  const tabId = crypto.randomUUID();

  const proof = await new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(audience)
    .setSubject(tabId)
    .setExpirationTime("24h")
    .sign(encoder.encode(adminToken));

  return {
    tabId,
    cookie: stringifySetCookie({ ...cookieOptions, name: cookieName(tabId), value: proof }),
  };
}

export function expireDashboardCookie(tabId: string): string {
  return stringifySetCookie({ ...cookieOptions, name: cookieName(tabId), value: "", maxAge: 0 });
}

export async function hasDashboardSession(request: Request, adminToken: string): Promise<boolean> {
  const tabId = requestTabId(request);

  if (!tabId || !adminToken) {
    return false;
  }

  const proof = parseCookie(request.headers.get("Cookie") ?? "")[cookieName(tabId)];

  if (!proof) {
    return false;
  }

  try {
    await jwtVerify(proof, encoder.encode(adminToken), {
      algorithms: ["HS256"],
      audience,
      subject: tabId,
      requiredClaims: ["exp"],
    });

    return true;
  } catch {
    return false;
  }
}
