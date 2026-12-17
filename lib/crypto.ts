import { createCipheriv, createDecipheriv, randomBytes } from "crypto";
function key() {
  const raw = process.env.ENCRYPTION_KEY;
  if (!raw || !/^[a-fA-F0-9]{64}$/.test(raw)) throw new Error("ENCRYPTION_KEY must be 64 hexadecimal characters");
  return Buffer.from(raw, "hex");
}
export function encryptSecret(value: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return { iv: iv.toString("hex"), data: encrypted.toString("hex"), tag: cipher.getAuthTag().toString("hex") };
}
export function decryptSecret(value: {iv:string;data:string;tag:string}) {
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(value.iv, "hex"));
  decipher.setAuthTag(Buffer.from(value.tag, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(value.data, "hex")), decipher.final()]).toString("utf8");
}
