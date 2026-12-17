import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
export const runtime = "nodejs";
export async function GET(){try{await getDb();return NextResponse.json({ok:true,database:"connected"})}catch{return NextResponse.json({ok:false,database:"disconnected"},{status:500})}}
