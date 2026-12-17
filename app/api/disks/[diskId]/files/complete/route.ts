import { NextRequest, NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/db";
import { getServerDisk } from "@/lib/serverDisk";
import { completeMultipart, verifyObjectSize } from "@/lib/storage";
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
    const diskObjectId = new ObjectId(diskId);
    const reservation = await db.collection("uploadReservations").findOne({
      reservationId: String(body.reservationId),
      diskId: diskObjectId,
    });
    if (!reservation) return NextResponse.json({error:"Upload reservation not found."},{status:404});

    if (reservation.multipartUploadId) {
      const parts = body.parts;
      if (!Array.isArray(parts) || !parts.length) {
        return NextResponse.json({error:"Multipart parts are required."},{status:400});
      }
      const normalized = parts.map((part:any)=>({ETag:String(part.ETag),PartNumber:Number(part.PartNumber)}));
      if (normalized.some((part)=>!part.ETag || !Number.isInteger(part.PartNumber))) {
        return NextResponse.json({error:"Invalid multipart parts."},{status:400});
      }
      await completeMultipart(
        loaded.credentials,
        String(reservation.objectKey),
        String(reservation.multipartUploadId),
        normalized,
      );
    } else {
      await verifyObjectSize(
        loaded.credentials,
        String(reservation.objectKey),
        Number(reservation.size),
      );
    }

    const file = {
      diskId: diskObjectId,
      name: String(reservation.fileName),
      objectKey: String(reservation.objectKey),
      size: Number(reservation.size),
      contentType: String(reservation.contentType),
      shareId: String(reservation.shareId),
      deleteToken: String(reservation.deleteToken),
      expiresAt: reservation.expiresAt ? new Date(reservation.expiresAt) : null,
      createdAt: new Date(),
      status:"ready",
    };
    const insert = await db.collection("files").insertOne(file);
    await db.collection("shareLinks").insertOne({
      shareId: file.shareId,
      fileId: insert.insertedId,
      diskId: diskObjectId,
      createdAt: new Date(),
      expiresAt: file.expiresAt,
    });
    await db.collection("disks").updateOne(
      {_id:diskObjectId},
      {$inc:{usedBytes:Number(reservation.size),reservedBytes:-Number(reservation.size)}},
    );
    await db.collection("uploadReservations").deleteOne({_id:reservation._id});
    return NextResponse.json({ok:true,fileId:String(insert.insertedId),shareId:file.shareId,deleteToken:file.deleteToken});
  } catch {
    return NextResponse.json({error:"Could not finalize upload."},{status:500});
  }
}
