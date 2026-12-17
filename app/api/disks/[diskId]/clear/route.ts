import { NextRequest, NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/db";
import { getServerDisk } from "@/lib/serverDisk";
import { deleteObjectVersions } from "@/lib/storage";
import { pinError, verifyAdminPin } from "@/lib/adminSecurity";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ diskId: string }> },
) {
  let body:any;
  try { body = await request.json(); } catch {
    return NextResponse.json({error:"Invalid request."},{status:400});
  }

  const pin = verifyAdminPin(request, String(body.pin || ""));
  if (!pin.ok) return pinError(pin);

  try {
    const { diskId } = await params;
    if (!ObjectId.isValid(diskId)) return NextResponse.json({error:"Invalid disk."},{status:400});
    const mode = String(body.mode || "");
    if (!["selected","all","expired"].includes(mode)) {
      return NextResponse.json({error:"Invalid clear mode."},{status:400});
    }
    if (mode === "all" && body.confirmAll !== "DELETE ALL") {
      return NextResponse.json({error:"Final confirmation is required."},{status:400});
    }
    const loaded = await getServerDisk(diskId);
    if (!loaded) return NextResponse.json({error:"Disk not found."},{status:404});

    const db = await getDb();
    const diskObjectId = new ObjectId(diskId);
    let query:any = {diskId:diskObjectId,status:{$ne:"deleting"}};
    if (mode === "selected") {
      if (!Array.isArray(body.fileIds) || !body.fileIds.length) {
        return NextResponse.json({error:"No files selected."},{status:400});
      }
      const ids = body.fileIds.filter((id:any)=>ObjectId.isValid(String(id))).map((id:any)=>new ObjectId(String(id)));
      if (!ids.length) return NextResponse.json({error:"Invalid file selection."},{status:400});
      query._id={$in:ids};
    } else if (mode === "expired") {
      query.expiresAt={$ne:null,$lte:new Date()};
    }

    const files = await db.collection("files").find(query).toArray();
    let releasedBytes = 0;
    let deletedCount = 0;
    const failures:string[] = [];

    for (const file of files) {
      if (file.status === "deleting") continue;
      const claimed = await db.collection("files").findOneAndUpdate(
        {_id:file._id,status:{$ne:"deleting"}},
        {$set:{status:"deleting"}},
        {returnDocument:"after"},
      );
      if (!claimed) continue;
      try {
        await deleteObjectVersions(loaded.credentials,String(file.objectKey));
      } catch {
        await db.collection("files").updateOne({_id:file._id,status:"deleting"},{$set:{status:"ready"}});
        failures.push(String(file._id));
        continue;
      }
      const deleted = await db.collection("files").findOneAndDelete({_id:file._id,status:"deleting"});
      if (!deleted) continue;
      await db.collection("shareLinks").deleteMany({fileId:deleted._id});
      releasedBytes += Number(deleted.size);
      deletedCount++;
    }

    if (deletedCount) {
      await db.collection("disks").updateOne(
        {_id:diskObjectId},
        {$inc:{usedBytes:-releasedBytes}},
      );
    }

    if (failures.length) {
      return NextResponse.json({
        ok:false,
        deletedCount,
        releasedBytes,
        failures,
        error:"Some files could not be deleted.",
      },{status:207});
    }
    return NextResponse.json({ok:true,deletedCount,releasedBytes});
  } catch {
    return NextResponse.json({error:"Could not clear storage."},{status:500});
  }
}
