import { NextRequest, NextResponse } from "next/server";

const COOKIE = "imazine_admin_session";

export async function middleware(request: NextRequest) {
  const token = request.cookies.get(COOKIE)?.value || "";
  const [expiresAt, signature, extra] = token.split(".");
  const secret = process.env.ADMIN_PIN;
  if (!secret || !expiresAt || !signature || extra || Number(expiresAt) <= Math.floor(Date.now() / 1000)) {
    return NextResponse.json({ error: "Admin PIN required." }, { status: 401 });
  }

  try {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const bytes = new Uint8Array(signature.match(/.{1,2}/g)?.map((part) => parseInt(part, 16)) || []);
    const valid = await crypto.subtle.verify("HMAC", key, bytes, new TextEncoder().encode(expiresAt));
    if (valid) return NextResponse.next();
  } catch {}
  return NextResponse.json({ error: "Admin PIN required." }, { status: 401 });
}

export const config = { matcher: ["/api/disks/:path*"] };
