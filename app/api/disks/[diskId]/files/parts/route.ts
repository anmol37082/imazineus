import { NextRequest, NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/db";
import { getServerDisk } from "@/lib/serverDisk";
import { presignUploadPart } from "@/lib/storage";
import { requireAdminSession } from "@/lib/adminSession";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ diskId: string }> },
) {
  const authError = requireAdminSession(request); if (authError) return authError;
  try {
    const { diskId } = await params;
    const loaded = await getServerDisk(diskId);
    if (!loaded) return NextResponse.json({error:"Disk not found."},{status:404});
    const body = await request.json();
    const partNumber = Number(body.partNumber);
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
      return NextResponse.json({error:"Invalid part number."},{status:400});
    }
    const db = await getDb();
    const reservation = await db.collection("uploadReservations").findOne({
      reservationId: String(body.reservationId),
      diskId: new ObjectId(diskId),
    });
    if (!reservation || !reservation.multipartUploadId) {
      return NextResponse.json({error:"Upload reservation not found."},{status:404});
    }
    const uploadUrl = await presignUploadPart(
      loaded.credentials,
      String(reservation.objectKey),
      String(reservation.multipartUploadId),
      partNumber,
    );
    return NextResponse.json({uploadUrl});
  } catch {
    return NextResponse.json({error:"Could not prepare upload part."},{status:500});
  }
}
