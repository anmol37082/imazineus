import { createHmac, timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";

export const ADMIN_SESSION_COOKIE = "imazine_admin_session";
const SESSION_TTL_SECONDS = 12 * 60 * 60;

function sign(expiry: string) {
  const secret = process.env.ADMIN_PIN;
  return secret ? createHmac("sha256", secret).update(expiry).digest("hex") : "";
}

export function createAdminSession() {
  const expiresAt = String(Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS);
  return { value: `${expiresAt}.${sign(expiresAt)}`, maxAge: SESSION_TTL_SECONDS };
}

export function hasAdminSession(request: NextRequest) {
  const token = request.cookies.get(ADMIN_SESSION_COOKIE)?.value || "";
  const [expiresAt, signature, extra] = token.split(".");
  if (!expiresAt || !signature || extra || Number(expiresAt) <= Math.floor(Date.now() / 1000)) return false;
  const expected = sign(expiresAt);
  if (!expected || signature.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}

export function requireAdminSession(request: NextRequest) {
  return hasAdminSession(request)
    ? null
    : NextResponse.json({ error: "Admin PIN required." }, { status: 401 });
}
