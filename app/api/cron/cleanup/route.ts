import { NextRequest, NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/db";
import { getServerDisk } from "@/lib/serverDisk";
import { abortMultipart, deleteObjectVersions } from "@/lib/storage";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({error:"Unauthorized."},{status:401});
  }
  try {
    const db = await getDb();
    const now = new Date();
    const expiredFiles = await db.collection("files").find({
      status:"ready",
      expiresAt:{$ne:null,$lte:now},
    }).toArray();
    for (const file of expiredFiles) {
      const loaded = await getServerDisk(String(file.diskId));
      if (!loaded) continue;
      await deleteObjectVersions(loaded.credentials,String(file.objectKey));
      await db.collection("files").deleteOne({_id:file._id});
      await db.collection("shareLinks").deleteMany({fileId:file._id});
      await db.collection("disks").updateOne({_id:file.diskId},{$inc:{usedBytes:-Number(file.size)}});
    }

    const reservations = await db.collection("uploadReservations").find({
      reservationExpiresAt:{$lte:now},
    }).toArray();
    for (const reservation of reservations) {
      const loaded = await getServerDisk(String(reservation.diskId));
      if (loaded && reservation.multipartUploadId) {
        await abortMultipart(loaded.credentials,String(reservation.objectKey),String(reservation.multipartUploadId)).catch(()=>undefined);
      }
      await db.collection("disks").updateOne({_id:new ObjectId(String(reservation.diskId))},{$inc:{reservedBytes:-Number(reservation.size)}});
      await db.collection("uploadReservations").deleteOne({_id:reservation._id});
    }
    return NextResponse.json({ok:true,expiredFiles:expiredFiles.length,reservations:reservations.length});
  } catch {
    return NextResponse.json({error:"Cleanup failed."},{status:500});
  }
}
