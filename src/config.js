export const DEFAULT_MAX_RETRIES = 3;
export const DEFAULT_BACKOFF_BASE = 2;
export const DEFAULT_LEASE_SECONDS = 30;
export const DEFAULT_REAPER_INTERVAL_MS = 5000;

export const CONFIG_MAX_RETRIES = "max_retries";
export const CONFIG_BACKOFF_BASE = "backoff-base";

export function normalizeConfigKey(key) {
  return String(key).trim().replace(/_/g, "-");
}

export function parseConfigValue(key, value) {
  const normalized = normalizeConfigKey(key);
  if (normalized === CONFIG_MAX_RETRIES || normalized === CONFIG_BACKOFF_BASE) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1) {
      throw new Error(`invalid numeric config value for ${key}`);
    }
    return n;
  }
  return value;
}
