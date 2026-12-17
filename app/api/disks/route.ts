import { NextRequest, NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/db";
import { encryptSecret } from "@/lib/crypto";
import { DISK_QUOTA_BYTES } from "@/lib/types";
import { configureBucketCors } from "@/lib/storage";
import { requireAdminSession } from "@/lib/adminSession";
export const runtime = "nodejs";
export async function GET(request:NextRequest){
 const authError=requireAdminSession(request);if(authError)return authError;
 try { const db=await getDb(); const docs=await db.collection("disks").find({}, {projection:{encryptedAppKey:0,keyId:0,endpoint:0}}).sort({createdAt:1}).toArray();
 return NextResponse.json({disks:docs.map(d=>({...d,_id:String(d._id)}))}); }
 catch(e){return NextResponse.json({error:"Database connection failed. Check MONGODB_URI."},{status:500})}
}
export async function POST(req:NextRequest){
 const authError=requireAdminSession(req);if(authError)return authError;
 try{
  const body=await req.json(); const {name,bucketName,endpoint,keyId,applicationKey}=body;
  if(![name,bucketName,endpoint,keyId,applicationKey].every((v)=>typeof v==="string"&&v.trim())) return NextResponse.json({error:"Please complete all fields."},{status:400});
  if(!/^https:\/\/s3\.[a-z0-9-]+\.backblazeb2\.com\/?$/.test(endpoint.trim())) return NextResponse.json({error:"Enter a valid Backblaze B2 S3 endpoint."},{status:400});
  const db=await getDb();
  const duplicate=await db.collection("disks").findOne({bucketName:bucketName.trim()});
  if(duplicate)return NextResponse.json({error:"This bucket is already connected."},{status:409});
  const result = await db.collection("disks").insertOne({name:name.trim(),bucketName:bucketName.trim(),endpoint:endpoint.trim().replace(/\/$/,""),keyId:keyId.trim(),encryptedAppKey:encryptSecret(applicationKey),quotaBytes:DISK_QUOTA_BYTES,usedBytes:0,createdAt:new Date()});
  let corsConfigured = false;
  try {
    await configureBucketCors({
      endpoint:endpoint.trim().replace(/\/$/,""),
      keyId:keyId.trim(),
      applicationKey:applicationKey.trim(),
      bucketName:bucketName.trim(),
    });
    corsConfigured = true;
  } catch {
    // CORS can require native B2 console/API permissions; the disk remains connected.
  }
  return NextResponse.json({ok:true,id:String(result.insertedId),corsConfigured},{status:201});
 }catch(e){return NextResponse.json({error:"Could not connect disk. Check server configuration."},{status:500})}
}
