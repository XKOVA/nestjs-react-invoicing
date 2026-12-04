/** Built-in public XKOVA sandbox API origin. It is always allowed. */
export const DEFAULT_XKOVA_API_ORIGIN = 'https://sandbox-api.xkova.com';
/** Built-in hosted signing page origin used when `XKOVA_SIGNING_ORIGIN` is unset. */
export const DEFAULT_XKOVA_SIGNING_ORIGIN = 'https://sign.xkova.com';

const ipv4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * Returns true only for an exact `https://host[:port]` origin: no path, query,
 * fragment, credentials, trailing slash, wildcard or IP-address host.
 */
export function isExactHttpsOrigin(value: string): boolean {
  if (!value || value.includes('*') || /\s/.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.origin !== value) return false;
  const host = url.hostname;
  return !(host.startsWith('[') || ipv4.test(host));
}

/**
 * Parses `XKOVA_ALLOWED_API_ORIGINS`, an optional comma-separated list of extra
 * exact HTTPS origins for another XKOVA installation. An unset or blank value
 * adds nothing. Any invalid or empty item rejects the whole value, so a typo
 * never silently widens or narrows the allowlist.
 *
 * @throws Error without echoing the configured value.
 * @example parseAllowedApiOrigins('https://api.example.test') // ['https://api.example.test']
 */
export function parseAllowedApiOrigins(value: string | undefined): string[] {
  if (value === undefined || value.trim() === '') return [];
  const items = value.split(',').map((item) => item.trim());
  if (!items.every(isExactHttpsOrigin))
    throw new Error(
      'Invalid XKOVA_ALLOWED_API_ORIGINS: use comma-separated exact https:// origins without paths, trailing slashes, wildcards or IP addresses',
    );
  return [...new Set(items)];
}

/**
 * Resolves the hosted signing page origin from optional `XKOVA_SIGNING_ORIGIN`.
 *
 * @throws Error when the value is not an exact HTTPS origin.
 */
export function resolveSigningOrigin(value: string | undefined): string {
  if (value === undefined || value.trim() === '')
    return DEFAULT_XKOVA_SIGNING_ORIGIN;
  if (!isExactHttpsOrigin(value))
    throw new Error(
      'Invalid XKOVA_SIGNING_ORIGIN: use one exact https:// origin without a path or trailing slash',
    );
  return value;
}

/**
 * Validates `XKOVA_API_URL` against the built-in origin plus explicitly
 * configured extra origins. Prefixes, paths and look-alike hosts are rejected.
 *
 * @throws Error when the URL is not allowed.
 */
export function resolveApiOrigin(
  apiUrl: string | undefined,
  allowedOrigins: readonly string[],
): string {
  if (
    !apiUrl ||
    ![DEFAULT_XKOVA_API_ORIGIN, ...allowedOrigins].includes(apiUrl)
  )
    throw new Error(
      'XKOVA_API_URL must equal https://sandbox-api.xkova.com or an exact origin listed in XKOVA_ALLOWED_API_ORIGINS; see docs/live-integration.md',
    );
  return apiUrl;
}
