import { createNeonAuth } from "@neon/auth/next/server";

let authInstance: ReturnType<typeof createNeonAuth> | undefined;

export function getAuth() {
  if (authInstance) return authInstance;
  const baseUrl = process.env.NEON_AUTH_BASE_URL;
  const secret = process.env.NEON_AUTH_COOKIE_SECRET;
  if (!baseUrl || !secret || secret.length < 32) {
    throw new Error("NEON_AUTH_BASE_URL und ein mindestens 32 Zeichen langes NEON_AUTH_COOKIE_SECRET sind für den Cloud-Modus erforderlich.");
  }
  authInstance = createNeonAuth({
    baseUrl,
    cookies: { secret },
  });
  return authInstance;
}
