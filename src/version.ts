// Release identity for the settings page, /api/version, and /api/health.
// OpenMos has no package.json; do not add one. APP_VERSION stays blank so a
// local or dev run shows "dev" and never impersonates a production number.
// Production injects the Worker var APP_VERSION from scripts/deploy.sh
// (Singapore date YY.MM.DD.x, no v prefix). BUILD_COMMIT is only the commit
// fallback when BUILD_ID is absent. Cache keys stay on BUILD_ID.
export const APP_VERSION = "";
export const BUILD_COMMIT = "2beed4a";

type VersionEnv = { APP_VERSION?: string; DEPLOYED_AT?: string } | null | undefined;

// Single entry for the date version. Callers must not format a date themselves.
export function resolveAppVersion(env: VersionEnv): string {
  const injected = env?.APP_VERSION?.trim();
  if (injected) return injected;
  const fallback = APP_VERSION.trim();
  return fallback || "dev";
}

// Null when this process was not given DEPLOYED_AT. Callers still emit the key.
export function resolveDeployedAt(env: VersionEnv): string | null {
  const value = env?.DEPLOYED_AT?.trim();
  return value || null;
}
