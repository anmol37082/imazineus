import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";

type Attempt = {count:number; resetAt:number};
const attempts = new Map<string, Attempt>();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;

export function verifyAdminPin(request: NextRequest, suppliedPin?: string) {
  const pin = String(suppliedPin || request.headers.get("x-admin-pin") || "");
  const expected = process.env.ADMIN_PIN;
  if (!expected) return {ok:false as const,status:503,error:"Admin PIN is not configured."};
  if (!pin) return {ok:false as const,status:400,error:"Admin PIN is required."};

  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    || request.headers.get("x-real-ip")
    || "local";
  const key = `${ip}:${request.nextUrl.pathname}`;
  const now = Date.now();
  const state = attempts.get(key);
  if (state && state.resetAt > now && state.count >= MAX_ATTEMPTS) {
    return {ok:false as const,status:429,error:"Too many incorrect PIN attempts. Try again later."};
  }
  if (state && state.resetAt <= now) attempts.delete(key);

  const supplied = Buffer.from(pin);
  const configured = Buffer.from(expected);
  const matches = supplied.length === configured.length
    && timingSafeEqual(supplied, configured);
  if (!matches) {
    const current = attempts.get(key);
    attempts.set(key, current && current.resetAt > now
      ? {count:current.count + 1,resetAt:current.resetAt}
      : {count:1,resetAt:now + WINDOW_MS});
    return {ok:false as const,status:401,error:"Incorrect admin PIN."};
  }
  attempts.delete(key);
  return {ok:true as const};
}

export function pinError(result: Exclude<ReturnType<typeof verifyAdminPin>, {ok:true}>) {
  return NextResponse.json({error:result.error},{status:result.status});
}
