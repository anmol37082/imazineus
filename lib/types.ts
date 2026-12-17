export type Disk = {
  _id?: string; name: string; bucketName: string; endpoint: string;
  keyId: string; encryptedAppKey: {iv:string;data:string;tag:string};
  quotaBytes: number; usedBytes: number; createdAt: Date;
};
export const DISK_QUOTA_BYTES = 10 * 1024 * 1024 * 1024;
