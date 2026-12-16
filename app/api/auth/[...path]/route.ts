import { getAuth } from "@/lib/auth/server";

type AuthMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type RouteContext = { params: Promise<{ path: string[] }> };

async function dispatch(request: Request, context: RouteContext, method: AuthMethod) {
  const handler = getAuth().handler()[method];
  if (!handler) return new Response("Method not allowed", { status: 405 });
  return handler(request, context);
}

export const GET = (request: Request, context: RouteContext) => dispatch(request, context, "GET");
export const POST = (request: Request, context: RouteContext) => dispatch(request, context, "POST");
export const PUT = (request: Request, context: RouteContext) => dispatch(request, context, "PUT");
export const PATCH = (request: Request, context: RouteContext) => dispatch(request, context, "PATCH");
export const DELETE = (request: Request, context: RouteContext) => dispatch(request, context, "DELETE");
