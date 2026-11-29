import { config } from "../config";
import { redisClient } from "./redis";

/*
 * bKash tokenized checkout: grant / refresh tokens cached in Redis.
 * Ported from the reference lib/bkash.ts (same TTL rules), with the
 * app name in the keys and a timeout on every request.
 */

const BKASH_ID_TOKEN_KEY = `${config.app_name.toLowerCase()}:payment:bkash:idToken`;

const BKASH_REFRESH_TOKEN_KEY = `${config.app_name.toLowerCase()}:payment:bkash:refreshToken`;

const REQUEST_TIMEOUT_MS = 15_000;

const tokenHeaders = () => ({
  "Content-Type": "application/json",
  Accept: "application/json",
  username: config.bkash_username,
  password: config.bkash_password,
});

const saveIdToken = (token: string) =>
  redisClient.set(BKASH_ID_TOKEN_KEY, token, {
    expiration: { type: "EX", value: 3600 },
  });

export const getBkashIdToken = async (): Promise<string> => {
  try {
    const bkashIdToken = await redisClient.get(BKASH_ID_TOKEN_KEY);
    const bkashIdTokenTTL = await redisClient.ttl(BKASH_ID_TOKEN_KEY);
    const bkashRefreshToken = await redisClient.get(BKASH_REFRESH_TOKEN_KEY);
    const bkashRefreshTokenTTL = await redisClient.ttl(BKASH_REFRESH_TOKEN_KEY);

    // ==========================================
    // 1. Refresh existing ID token
    // ==========================================

    if (
      (bkashIdTokenTTL <= 600 || !bkashIdToken) &&
      bkashRefreshToken &&
      bkashRefreshTokenTTL > 600
    ) {
      const response = await fetch(
        `${config.bkash_base_url}/tokenized/checkout/token/refresh`,
        {
          method: "POST",
          headers: tokenHeaders(),
          body: JSON.stringify({
            app_key: config.bkash_app_key,
            app_secret: config.bkash_app_secret,
            refresh_token: bkashRefreshToken,
          }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );

      if (!response.ok) {
        throw new Error("Failed to refresh bKash ID token");
      }

      const result = await response.json();

      await saveIdToken(result.id_token);

      return result.id_token;
    }

    // ==========================================
    // 2. Existing ID token is still valid
    // ==========================================

    if (bkashIdToken && bkashIdTokenTTL > 600) {
      return bkashIdToken;
    }

    // ==========================================
    // 3. Generate new token
    // ==========================================

    const response = await fetch(
      `${config.bkash_base_url}/tokenized/checkout/token/grant`,
      {
        method: "POST",
        headers: tokenHeaders(),
        body: JSON.stringify({
          app_key: config.bkash_app_key,
          app_secret: config.bkash_app_secret,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );

    if (!response.ok) {
      throw new Error("Failed to get bKash ID token");
    }

    const result = await response.json();

    if (!result.id_token) {
      throw new Error(result.statusMessage || "bKash did not return a token");
    }

    await saveIdToken(result.id_token);

    await redisClient.set(BKASH_REFRESH_TOKEN_KEY, result.refresh_token, {
      expiration: { type: "EX", value: 28 * 24 * 3600 },
    });

    return result.id_token;
  } catch (error) {
    throw new Error(
      `Error in getBkashIdToken: ${
        error instanceof Error ? error.message : "Unknown error"
      }`,
    );
  }
};

/*
 * Authorised call to a tokenized checkout endpoint; returns the JSON body.
 * `baseUrl` lets refunds use the v2 API (BKASH_REFUND_URL).
 */
export const bkashRequest = async <T = Record<string, unknown>>(
  path: string,
  body: Record<string, unknown>,
  baseUrl: string = config.bkash_base_url,
): Promise<T> => {
  const idToken = await getBkashIdToken();

  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      Authorization: idToken,
      "X-App-Key": config.bkash_app_key,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const result = (await response.json().catch(() => null)) as T | null;

  if (!result) {
    throw new Error(`bKash ${path} returned ${response.status}`);
  }

  return result;
};

export const isBkashConfigured = () =>
  Boolean(
    config.bkash_base_url &&
      config.bkash_app_key &&
      config.bkash_app_secret &&
      config.bkash_username &&
      config.bkash_password,
  );
