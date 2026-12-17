import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export type DiskCredentials = {
  endpoint: string;
  keyId: string;
  applicationKey: string;
  bucketName: string;
};

export function regionFromEndpoint(endpoint: string) {
  const match = endpoint.match(/^https:\/\/s3\.([^.]+)\.backblazeb2\.com/i);
  if (!match) throw new Error("Unsupported B2 endpoint");
  return match[1];
}

export function s3Client(disk: DiskCredentials) {
  return new S3Client({
    region: regionFromEndpoint(disk.endpoint),
    endpoint: disk.endpoint,
    forcePathStyle: true,
    credentials: {
      accessKeyId: disk.keyId,
      secretAccessKey: disk.applicationKey,
    },
  });
}

export async function configureBucketCors(disk: DiskCredentials) {
  const configuredUrl = process.env.NEXT_PUBLIC_APP_URL?.trim();
  const origins = Array.from(new Set([
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    ...(configuredUrl ? [configuredUrl.replace(/\/$/, "")] : []),
  ]));
  const authorization = await fetch("https://api.backblazeb2.com/b2api/v3/b2_authorize_account", {
    headers: {
      Authorization: `Basic ${Buffer.from(`${disk.keyId}:${disk.applicationKey}`).toString("base64")}`,
    },
  });
  if (!authorization.ok) throw new Error(`B2 native authorization failed (${authorization.status})`);
  const auth:any = await authorization.json();
  const apiUrl = String(auth.apiInfo?.storageApi?.apiUrl || "").replace(/\/$/, "");
  if (!apiUrl || !auth.authorizationToken) {
    throw new Error(`B2 native authorization returned unexpected response (status ${authorization.status}; fields ${Object.keys(auth).join(",") || "none"})`);
  }
  const listResponse = await fetch(`${apiUrl}/b2api/v3/b2_list_buckets`, {
    method:"POST",
    headers:{"Authorization":String(auth.authorizationToken),"Content-Type":"application/json"},
    body:JSON.stringify({accountId:String(auth.accountId),bucketName:disk.bucketName}),
  });
  if (!listResponse.ok) throw new Error(`B2 bucket lookup failed (${listResponse.status})`);
  const buckets:any = await listResponse.json();
  const bucket = (buckets.buckets || []).find((item:any)=>item.bucketName === disk.bucketName);
  if (!bucket) throw new Error("B2 bucket was not found");

  const updateResponse = await fetch(`${apiUrl}/b2api/v3/b2_update_bucket`, {
    method:"POST",
    headers:{"Authorization":String(auth.authorizationToken),"Content-Type":"application/json"},
    body:JSON.stringify({
      accountId:String(auth.accountId),
      bucketId:String(bucket.bucketId),
      corsRules:[{
        corsRuleName:"dropnest-browser",
        allowedOrigins:origins,
        allowedHeaders:["*"],
        allowedOperations:["s3_put","s3_get","s3_head","s3_delete"],
        exposeHeaders:["ETag","Content-Length"],
        maxAgeSeconds:3600,
      }],
    }),
  });
  if (!updateResponse.ok) {
    const detail = await updateResponse.text();
    throw new Error(`B2 native CORS update failed (${updateResponse.status}) ${detail.slice(0,200)}`);
  }
}

export async function presignPut(disk: DiskCredentials, key: string, contentType: string) {
  const client = s3Client(disk);
  return getSignedUrl(
    client,
    new PutObjectCommand({ Bucket: disk.bucketName, Key: key, ContentType: contentType }),
    { expiresIn: 900 },
  );
}

export async function initiateMultipart(disk: DiskCredentials, key: string, contentType: string) {
  const client = s3Client(disk);
  const result = await client.send(new CreateMultipartUploadCommand({
    Bucket: disk.bucketName,
    Key: key,
    ContentType: contentType,
  }));
  if (!result.UploadId) throw new Error("B2 did not return an upload ID");
  return result.UploadId;
}

export async function presignUploadPart(disk: DiskCredentials, key: string, uploadId: string, partNumber: number) {
  const client = s3Client(disk);
  return getSignedUrl(
    client,
    new UploadPartCommand({ Bucket: disk.bucketName, Key: key, UploadId: uploadId, PartNumber: partNumber }),
    { expiresIn: 900 },
  );
}

export async function completeMultipart(
  disk: DiskCredentials,
  key: string,
  uploadId: string,
  parts: Array<{ ETag: string; PartNumber: number }>,
) {
  const client = s3Client(disk);
  await client.send(new CompleteMultipartUploadCommand({
    Bucket: disk.bucketName,
    Key: key,
    UploadId: uploadId,
    MultipartUpload: { Parts: parts },
  }));
}

export async function abortMultipart(disk: DiskCredentials, key: string, uploadId: string) {
  const client = s3Client(disk);
  await client.send(new AbortMultipartUploadCommand({
    Bucket: disk.bucketName,
    Key: key,
    UploadId: uploadId,
  }));
}

export async function presignDownload(disk: DiskCredentials, key: string, fileName: string) {
  const client = s3Client(disk);
  return getSignedUrl(
    client,
    new GetObjectCommand({
      Bucket: disk.bucketName,
      Key: key,
      ResponseContentDisposition: `attachment; filename="${fileName.replace(/["\\r\\n]/g, "_")}"`,
    }),
    { expiresIn: 300 },
  );
}

export async function verifyObjectSize(disk: DiskCredentials, key: string, expectedSize: number) {
  const client = s3Client(disk);
  const result = await client.send(new HeadObjectCommand({
    Bucket: disk.bucketName,
    Key: key,
  }));
  if (result.ContentLength !== expectedSize) {
    throw new Error("Uploaded object size does not match reservation");
  }
}

export async function deleteObjectVersions(disk: DiskCredentials, key: string) {
  const client = s3Client(disk);
  let keyMarker: string | undefined;
  let versionIdMarker: string | undefined;
  do {
    const page = await client.send(new ListObjectVersionsCommand({
      Bucket: disk.bucketName,
      Prefix: key,
      KeyMarker: keyMarker,
      VersionIdMarker: versionIdMarker,
    }));
    const objects = [
      ...(page.Versions || []).filter((item) => item.Key === key).map((item) => ({
        Key: item.Key,
        VersionId: item.VersionId,
      })),
      ...(page.DeleteMarkers || []).filter((item) => item.Key === key).map((item) => ({
        Key: item.Key,
        VersionId: item.VersionId,
      })),
    ].filter((item): item is {Key: string; VersionId: string} => Boolean(item.Key && item.VersionId));
    if (objects.length) {
      const deleted = await client.send(new DeleteObjectsCommand({
        Bucket: disk.bucketName,
        Delete: { Objects: objects, Quiet: true },
      }));
      if (deleted.Errors?.length) {
        throw new Error(deleted.Errors.map((item)=>item.Code || "Delete failed").join(", "));
      }
    }
    keyMarker = page.NextKeyMarker;
    versionIdMarker = page.NextVersionIdMarker;
  } while (keyMarker);

  const remaining = await client.send(new ListObjectVersionsCommand({
    Bucket: disk.bucketName,
    Prefix: key,
  }));
  if (
    [...(remaining.Versions || []),...(remaining.DeleteMarkers || [])]
      .some((item)=>item.Key === key)
  ) {
    throw new Error("B2 object versions remain after deletion");
  }
}
