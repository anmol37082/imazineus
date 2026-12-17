import { NextRequest, NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/db";
import { getServerDisk } from "@/lib/serverDisk";
import { abortMultipart } from "@/lib/storage";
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
    const db = await getDb();
    const reservation = await db.collection("uploadReservations").findOne({
      reservationId:String(body.reservationId),
      diskId:new ObjectId(diskId),
    });
    if (!reservation) return NextResponse.json({ok:true});
    if (reservation.multipartUploadId) {
      await abortMultipart(loaded.credentials,String(reservation.objectKey),String(reservation.multipartUploadId)).catch(()=>undefined);
    }
    await db.collection("uploadReservations").deleteOne({_id:reservation._id});
    await db.collection("disks").updateOne({_id:new ObjectId(diskId)},{$inc:{reservedBytes:-Number(reservation.size)}});
    return NextResponse.json({ok:true});
  } catch {
    return NextResponse.json({error:"Could not cancel upload."},{status:500});
  }
}
