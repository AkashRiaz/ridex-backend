import { config } from "../config";

/*
 * SSLCommerz (cards, mobile wallets, internet banking) over plain fetch:
 * session init is a form POST, validation and refunds are GET + JSON.
 */

const REQUEST_TIMEOUT_MS = 15_000;

export const sslcommerzBaseUrl = () =>
  config.sslcommerz_is_live
    ? "https://securepay.sslcommerz.com"
    : "https://sandbox.sslcommerz.com";

const credentials = () => ({
  store_id: config.sslcommerz_store_id,
  store_passwd: config.sslcommerz_store_password,
});

export const sslcommerzPost = async <T = Record<string, unknown>>(
  path: string,
  form: Record<string, string>,
): Promise<T> => {
  const response = await fetch(`${sslcommerzBaseUrl()}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...credentials(), ...form }).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const result = (await response.json().catch(() => null)) as T | null;

  if (!result) {
    throw new Error(`SSLCommerz ${path} returned ${response.status}`);
  }

  return result;
};

export const sslcommerzGet = async <T = Record<string, unknown>>(
  path: string,
  params: Record<string, string>,
): Promise<T> => {
  const query = new URLSearchParams({
    ...credentials(),
    ...params,
    format: "json",
  });

  const response = await fetch(`${sslcommerzBaseUrl()}${path}?${query}`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const result = (await response.json().catch(() => null)) as T | null;

  if (!result) {
    throw new Error(`SSLCommerz ${path} returned ${response.status}`);
  }

  return result;
};

export const isSslcommerzConfigured = () =>
  Boolean(config.sslcommerz_store_id && config.sslcommerz_store_password);
