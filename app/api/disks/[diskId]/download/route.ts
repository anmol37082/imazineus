import { GetObjectCommand } from "@aws-sdk/client-s3";
import { ObjectId } from "mongodb";
import { Readable } from "node:stream";
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getServerDisk } from "@/lib/serverDisk";
import { requireAdminSession } from "@/lib/adminSession";
import { s3Client } from "@/lib/storage";

export const runtime = "nodejs";

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function updateCrc(crc: number, bytes: Uint8Array) {
  let value = crc;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return value >>> 0;
}

function u16(value: number) { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b; }
function u32(value: number) { const b = Buffer.alloc(4); b.writeUInt32LE(value >>> 0); return b; }
function u64(value: bigint) { const b = Buffer.alloc(8); b.writeBigUInt64LE(value); return b; }

function cleanFilename(name: string) {
  const cleaned = name.normalize("NFKC").replace(/[\\/\x00-\x1f\x7f]/g, "_").trim();
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned.slice(0, 240) : "file";
}

type ArchiveFile = { name: string; objectKey: string };

async function* zipStream(files: ArchiveFile[], client: ReturnType<typeof s3Client>, bucketName: string) {
  let offset = BigInt(0);
  const directory: Array<{ name: Buffer; crc: number; size: bigint; offset: bigint }> = [];
  const emit = (chunk: Buffer) => { offset += BigInt(chunk.length); return chunk; };

  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const localOffset = offset;
    const localExtra = Buffer.concat([u16(1), u16(16), u64(BigInt(0)), u64(BigInt(0))]);
    const localHeader = Buffer.concat([
      u32(0x04034b50), u16(45), u16(0x0808), u16(0), u16(0), u16(0),
      u32(0), u32(0xffffffff), u32(0xffffffff), u16(name.length), u16(localExtra.length), name, localExtra,
    ]);
    yield emit(localHeader);

    const response = await client.send(new GetObjectCommand({ Bucket: bucketName, Key: file.objectKey }));
    if (!response.Body) throw new Error(`Could not read ${file.name}`);
    let crc = 0xffffffff;
    let size = BigInt(0);
    for await (const chunk of response.Body as AsyncIterable<Uint8Array>) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      crc = updateCrc(crc, bytes);
      size += BigInt(bytes.length);
      yield emit(bytes);
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const descriptor = Buffer.concat([u32(0x08074b50), u32(crc), u64(size), u64(size)]);
    yield emit(descriptor);
    directory.push({ name, crc, size, offset: localOffset });
  }

  const directoryOffset = offset;
  for (const entry of directory) {
    const extra = Buffer.concat([u16(1), u16(24), u64(entry.size), u64(entry.size), u64(entry.offset)]);
    const header = Buffer.concat([
      u32(0x02014b50), u16(45), u16(45), u16(0x0808), u16(0), u16(0), u16(0),
      u32(entry.crc), u32(0xffffffff), u32(0xffffffff), u16(entry.name.length), u16(extra.length),
      u16(0), u16(0), u16(0), u32(0), u32(0xffffffff), entry.name, extra,
    ]);
    yield emit(header);
  }

  const directorySize = offset - directoryOffset;
  const zip64Offset = offset;
  yield emit(Buffer.concat([
    u32(0x06064b50), u64(BigInt(44)), u16(45), u16(45), u32(0), u32(0),
    u64(BigInt(directory.length)), u64(BigInt(directory.length)), u64(directorySize), u64(directoryOffset),
  ]));
  yield emit(Buffer.concat([u32(0x07064b50), u32(0), u64(zip64Offset), u32(1)]));
  yield emit(Buffer.concat([
    u32(0x06054b50), u16(0), u16(0), u16(0xffff), u16(0xffff), u32(0xffffffff), u32(0xffffffff), u16(0),
  ]));
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ diskId: string }> }) {
  const authError = requireAdminSession(request);
  if (authError) return authError;

  const ids = Array.from(new Set((request.nextUrl.searchParams.get("ids") || "").split(",").filter(Boolean)));
  if (!ids.length || ids.length > 500 || ids.some((id) => !ObjectId.isValid(id))) {
    return NextResponse.json({ error: "Select between 1 and 500 valid files." }, { status: 400 });
  }

  try {
    const { diskId } = await params;
    const loaded = await getServerDisk(diskId);
    if (!loaded) return NextResponse.json({ error: "Disk not found." }, { status: 404 });
    const db = await getDb();
    const documents = await db.collection("files").find({
      _id: { $in: ids.map((id) => new ObjectId(id)) },
      diskId: new ObjectId(diskId),
      status: "ready",
    }).toArray();
    if (documents.length !== ids.length) return NextResponse.json({ error: "One or more selected files are unavailable." }, { status: 404 });

    const usedNames = new Set<string>();
    const files = documents.map((document) => {
      const base = cleanFilename(String(document.name));
      let name = base;
      let suffix = 2;
      while (usedNames.has(name.toLocaleLowerCase())) {
        const dot = base.lastIndexOf(".");
        name = dot > 0 ? `${base.slice(0, dot)} (${suffix++})${base.slice(dot)}` : `${base} (${suffix++})`;
      }
      usedNames.add(name.toLocaleLowerCase());
      return { name, objectKey: String(document.objectKey) };
    });
    const stream = Readable.toWeb(Readable.from(zipStream(files, s3Client(loaded.credentials), loaded.credentials.bucketName)));
    return new Response(stream as ReadableStream, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="selected-files-${new Date().toISOString().slice(0, 10)}.zip"`,
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json({ error: "Could not prepare selected downloads." }, { status: 500 });
  }
}
