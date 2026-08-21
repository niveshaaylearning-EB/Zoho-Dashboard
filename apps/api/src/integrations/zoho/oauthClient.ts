import { env } from "../../config/env.js";

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

let cached: CachedToken | null = null;

/**
 * Zoho OAuth 2.0 refresh-token exchange (spec Section 9 / Section 18 docs).
 * Token endpoint and data-center domain are account-specific — configured
 * via ZOHO_ACCOUNTS_DOMAIN (e.g. accounts.zoho.in, accounts.zoho.com).
 */
export async function getZohoAccessToken(): Promise<string> {
  if (env.ZOHO_MOCK) {
    return "mock-access-token";
  }

  if (cached && cached.expiresAt > Date.now() + 30_000) {
    return cached.accessToken;
  }

  if (!env.ZOHO_CLIENT_ID || !env.ZOHO_CLIENT_SECRET || !env.ZOHO_REFRESH_TOKEN) {
    throw new Error("Zoho OAuth credentials are not configured (ZOHO_CLIENT_ID/SECRET/REFRESH_TOKEN)");
  }

  const url = new URL(`https://${env.ZOHO_ACCOUNTS_DOMAIN}/oauth/v2/token`);
  url.searchParams.set("grant_type", "refresh_token");
  url.searchParams.set("client_id", env.ZOHO_CLIENT_ID);
  url.searchParams.set("client_secret", env.ZOHO_CLIENT_SECRET);
  url.searchParams.set("refresh_token", env.ZOHO_REFRESH_TOKEN);

  const response = await fetch(url, { method: "POST" });
  const data = (await response.json()) as { access_token?: string; expires_in?: number; error?: string };

  if (!response.ok || !data.access_token) {
    throw new Error(`Zoho token refresh failed: ${data.error ?? response.statusText}`);
  }

  cached = {
    accessToken: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  };
  return cached.accessToken;
}

export async function zohoAuthHeader(): Promise<Record<string, string>> {
  const token = await getZohoAccessToken();
  return { Authorization: `Zoho-oauthtoken ${token}` };
}
