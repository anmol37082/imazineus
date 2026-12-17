import { NextRequest, NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { randomBytes, randomUUID } from "crypto";
import { getDb } from "@/lib/db";
import { getServerDisk } from "@/lib/serverDisk";
import { DISK_QUOTA_BYTES } from "@/lib/types";
import { abortMultipart, deleteObjectVersions, initiateMultipart, presignPut } from "@/lib/storage";
import { requireAdminSession } from "@/lib/adminSession";

export const runtime = "nodejs";
const MULTIPART_THRESHOLD = 100 * 1024 * 1024;

function safeName(name: string) {
  const cleaned = name.normalize("NFKC").replace(/[^\w.\- ()]/g, "_").replace(/[.]{2,}/g, ".").trim();
  return (cleaned || "file").slice(0, 180);
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ diskId: string }> },
) {
  const authError = requireAdminSession(_request); if (authError) return authError;
  try {
    const { diskId } = await params;
    const loaded = await getServerDisk(diskId);
    if (!loaded) return NextResponse.json({error:"Disk not found."},{status:404});

    const db = await getDb();
    const diskObjectId = new ObjectId(diskId);
    const expired = await db.collection("files").find({
      diskId: diskObjectId,
      status: "ready",
      expiresAt: {$ne: null, $lte: new Date()},
    }).toArray();
    for (const file of expired) {
      try {
        await deleteObjectVersions(loaded.credentials, String(file.objectKey));
        await db.collection("files").deleteOne({_id:file._id});
        await db.collection("shareLinks").deleteMany({fileId:file._id});
        await db.collection("disks").updateOne({_id:diskObjectId}, {$inc:{usedBytes:-Number(file.size)}});
      } catch {
        // Keep the expired record so a later cleanup attempt can retry it.
      }
    }

    const files = await db.collection("files").find(
      {diskId: diskObjectId, status: "ready"},
      {projection:{deleteToken:0}},
    ).sort({createdAt:-1}).toArray();
    return NextResponse.json({files:files.map((file)=>({...file,_id:String(file._id),diskId:String(file.diskId)}))});
  } catch {
    return NextResponse.json({error:"Could not load files."},{status:500});
  }
}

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
    const fileName = typeof body.fileName === "string" ? safeName(body.fileName) : "";
    const size = Number(body.size);
    const contentType = typeof body.contentType === "string" ? body.contentType.slice(0,255) : "application/octet-stream";
    if (!fileName || !Number.isSafeInteger(size) || size <= 0 || size > DISK_QUOTA_BYTES) {
      return NextResponse.json({error:"Invalid file name or size."},{status:400});
    }

    const expiry = body.expiry === "24h" ? 24 * 60 * 60 * 1000 :
      body.expiry === "7d" ? 7 * 24 * 60 * 60 * 1000 : 0;
    const expiresAt = expiry ? new Date(Date.now() + expiry) : null;
    const db = await getDb();
    const diskObjectId = new ObjectId(diskId);
    const quota = Number(loaded.disk.quotaBytes || DISK_QUOTA_BYTES);
    const updated = await db.collection("disks").findOneAndUpdate(
      {
        _id: diskObjectId,
        $expr: {$lte:[
          {$add:[
            {$ifNull:["$usedBytes",0]},
            {$ifNull:["$reservedBytes",0]},
            size,
          ]},
          quota,
        ]},
      },
      {$inc:{reservedBytes:size}},
      {returnDocument:"after"},
    );
    if (!updated) return NextResponse.json({error:"Not enough disk space."},{status:409});

    const shareId = randomBytes(12).toString("base64url");
    const deleteToken = randomBytes(24).toString("base64url");
    const objectKey = `files/${shareId}/${randomUUID()}-${fileName}`;
    const reservationId = randomUUID();
    let multipartUploadId: string | undefined;
    try {
      if (size >= MULTIPART_THRESHOLD) {
        multipartUploadId = await initiateMultipart(loaded.credentials, objectKey, contentType);
      }
      await db.collection("uploadReservations").insertOne({
        reservationId,
        diskId: diskObjectId,
        shareId,
        objectKey,
        fileName,
        contentType,
        size,
        expiresAt,
        multipartUploadId,
        deleteToken,
        createdAt:new Date(),
        reservationExpiresAt:new Date(Date.now() + 24 * 60 * 60 * 1000),
      });
    } catch {
      if (multipartUploadId) {
        await abortMultipart(loaded.credentials, objectKey, multipartUploadId).catch(()=>undefined);
      }
      await db.collection("disks").updateOne({_id:diskObjectId}, {$inc:{reservedBytes:-size}});
      return NextResponse.json({error:"Could not start B2 upload."},{status:502});
    }

    if (size < MULTIPART_THRESHOLD) {
      const uploadUrl = await presignPut(loaded.credentials, objectKey, contentType);
      return NextResponse.json({
        reservationId,
        multipart: false,
        uploadUrl,
        objectKey,
        shareId,
        deleteToken,
      });
    }
    return NextResponse.json({
      reservationId,
      multipart: true,
      uploadId: multipartUploadId,
      objectKey,
      shareId,
      deleteToken,
    });
  } catch {
    return NextResponse.json({error:"Could not initiate upload."},{status:500});
  }
}
