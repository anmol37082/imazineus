import { MongoClient, Db } from "mongodb";
declare global { var _mongoClientPromise: Promise<MongoClient> | undefined; }

export async function getDb(): Promise<Db> {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("Missing MONGODB_URI environment variable");

  if (!global._mongoClientPromise) {
    global._mongoClientPromise = new MongoClient(uri).connect();
  }

  const client = await global._mongoClientPromise;
  const db = client.db();
  await Promise.all([
    db.collection("disks").createIndex({bucketName:1},{unique:true}),
    db.collection("files").createIndex({diskId:1,createdAt:-1}),
    db.collection("files").createIndex({expiresAt:1},{sparse:true}),
    db.collection("shareLinks").createIndex({shareId:1},{unique:true}),
    db.collection("uploadReservations").createIndex({reservationId:1},{unique:true}),
    db.collection("uploadReservations").createIndex({reservationExpiresAt:1},{expireAfterSeconds:0}),
  ]).catch(()=>undefined);
  return db;
}
