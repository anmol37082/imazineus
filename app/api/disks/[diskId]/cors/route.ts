import { NextRequest, NextResponse } from "next/server";
import { getServerDisk } from "@/lib/serverDisk";
import { configureBucketCors } from "@/lib/storage";
import { requireAdminSession } from "@/lib/adminSession";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ diskId: string }> },
) {
  const authError = requireAdminSession(request); if (authError) return authError;
  try {
    const { diskId } = await params;
    const loaded = await getServerDisk(diskId);
    if (!loaded) return NextResponse.json({error:"Disk not found."},{status:404});
    await configureBucketCors(loaded.credentials);
    return NextResponse.json({ok:true,corsConfigured:true});
  } catch (error) {
    console.error("B2 CORS configuration failed", error);
    const providerMessage = error instanceof Error ? error.message : "";
    if (providerMessage.includes("B2 Native CORS rules")) {
      return NextResponse.json({
        error:"This bucket uses Backblaze native CORS rules, which cannot be updated through the S3 API. Update them in the Backblaze bucket CORS Rules screen for http://localhost:3000 (and production origin), including S3 PUT/GET/HEAD/DELETE.",
      },{status:409});
    }
    return NextResponse.json({
      error:"B2 rejected CORS configuration. Configure bucket CORS in the Backblaze console or grant the application key CORS write permission.",
    },{status:502});
  }
}
