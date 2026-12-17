import { NextRequest, NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/db";
import { getServerDisk } from "@/lib/serverDisk";
import { deleteObjectVersions } from "@/lib/storage";
import { pinError, verifyAdminPin } from "@/lib/adminSecurity";

export const runtime = "nodejs";

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ diskId: string; fileId: string }> },
) {
  try {
    const { diskId, fileId } = await params;
    let suppliedPin = request.headers.get("x-admin-pin") || "";
    if (request.headers.get("content-type")?.includes("application/json")) {
      try {
        const body = await request.json();
        suppliedPin = String(body.pin || suppliedPin);
      } catch {
        return NextResponse.json({error:"Invalid request."},{status:400});
      }
    }
    const pin = verifyAdminPin(request, suppliedPin);
    if (!pin.ok) return pinError(pin);
    if (!ObjectId.isValid(fileId)) return NextResponse.json({error:"File not found."},{status:404});
    const loaded = await getServerDisk(diskId);
    if (!loaded) return NextResponse.json({error:"Disk not found."},{status:404});
    const db = await getDb();
    const file = await db.collection("files").findOne({_id:new ObjectId(fileId),diskId:new ObjectId(diskId)});
    if (!file) return NextResponse.json({error:"File not found."},{status:404});
    if (file.status === "deleting") return NextResponse.json({error:"File deletion is already in progress."},{status:409});
    const claimed = await db.collection("files").findOneAndUpdate(
      {_id:file._id,status:{$ne:"deleting"}},
      {$set:{status:"deleting"}},
      {returnDocument:"after"},
    );
    if (!claimed) return NextResponse.json({error:"File is already being deleted."},{status:409});
    try {
      await deleteObjectVersions(loaded.credentials,String(file.objectKey));
    } catch {
      await db.collection("files").updateOne({_id:file._id,status:"deleting"},{$set:{status:"ready"}});
      return NextResponse.json({error:"Backblaze deletion failed. File remains available."},{status:502});
    }
    const deleted = await db.collection("files").findOneAndDelete({_id:file._id,status:"deleting"});
    if (!deleted) return NextResponse.json({error:"File deletion state changed. Refresh and retry.",status:409});
    await db.collection("shareLinks").deleteMany({fileId:file._id});
    await db.collection("disks").updateOne({_id:new ObjectId(diskId)},{$inc:{usedBytes:-Number(deleted.size)}});
    return NextResponse.json({ok:true,releasedBytes:Number(deleted.size)});
  } catch {
    return NextResponse.json({error:"Could not delete file."},{status:500});
  }
}
