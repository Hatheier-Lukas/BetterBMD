import { NextRequest, NextResponse } from "next/server";
import { getAuth } from "@/lib/auth/server";

export default async function proxy(request: NextRequest) {
  if (request.nextUrl.pathname.startsWith("/api/")) return NextResponse.next();
  return getAuth().middleware({
    loginUrl: "/auth/sign-in",
    publicRoutes: ["/", "/auth/sign-in", "/auth/sign-up"],
  })(request);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
