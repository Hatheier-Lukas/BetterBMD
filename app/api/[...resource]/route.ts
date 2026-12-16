import { NextRequest } from "next/server";
import { handleCloudApi } from "@/lib/cloud-api";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ resource: string[] }> };

async function dispatch(request: NextRequest, context: RouteContext) {
  const { resource } = await context.params;
  return handleCloudApi(request, resource);
}

export const GET = dispatch;
export const POST = dispatch;
