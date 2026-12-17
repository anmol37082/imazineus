import { NextRequest, NextResponse } from "next/server";
import { verifyAdminPin } from "@/lib/adminSecurity";
import { ADMIN_SESSION_COOKIE, createAdminSession, hasAdminSession } from "@/lib/adminSession";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return NextResponse.json({ authenticated: hasAdminSession(request) });
}

export async function POST(request: NextRequest) {
  let body: { pin?: string };
  try { body = await request.json(); }
  catch { return NextResponse.json({ error: "Enter your admin PIN." }, { status: 400 }); }

  const result = verifyAdminPin(request, String(body.pin || ""));
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });

  const session = createAdminSession();
  const response = NextResponse.json({ authenticated: true });
  response.cookies.set(ADMIN_SESSION_COOKIE, session.value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: session.maxAge,
  });
  return response;
}
