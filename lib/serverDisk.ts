import { ObjectId } from "mongodb";
import { decryptSecret } from "@/lib/crypto";
import { getDb } from "@/lib/db";

export async function getServerDisk(diskId: string) {
  if (!ObjectId.isValid(diskId)) return null;
  const db = await getDb();
  const disk = await db.collection("disks").findOne({_id: new ObjectId(diskId)});
  if (!disk) return null;
  return {
    disk,
    credentials: {
      endpoint: String(disk.endpoint),
      keyId: String(disk.keyId),
      applicationKey: decryptSecret(disk.encryptedAppKey),
      bucketName: String(disk.bucketName),
    },
  };
}
