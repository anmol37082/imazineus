import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getServerDisk } from "@/lib/serverDisk";
import { presignDownload } from "@/lib/storage";

export const runtime = "nodejs";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ shareId: string }> },
) {
  try {
    const { shareId } = await params;
    const db = await getDb();
    const link = await db.collection("shareLinks").findOne({shareId});
    if (!link) return new NextResponse("Link not found", {status:404});
    if (link.expiresAt && new Date(link.expiresAt).getTime() <= Date.now()) {
      return new NextResponse("Link expired", {status:410});
    }
    const file = await db.collection("files").findOne({_id:link.fileId,status:"ready"});
    if (!file) return new NextResponse("File not found", {status:404});
    const loaded = await getServerDisk(String(file.diskId));
    if (!loaded) return new NextResponse("Storage unavailable", {status:404});
    const url = await presignDownload(loaded.credentials,String(file.objectKey),String(file.name));
    return NextResponse.redirect(url,302);
  } catch {
    return new NextResponse("Could not create download", {status:500});
  }
}
