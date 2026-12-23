// Build identity for the system-info endpoint. SMSinBox reads its version
// from package.json; OpenMos has no package.json, so these stay source
// constants. APP_VERSION is blank until a release version is assigned.
// BUILD_COMMIT is only a fallback: the settings page reads the commit that is
// actually deployed from the BUILD_ID var scripts/deploy.sh injects, so this
// constant can (and did) go stale without the panel lying about it. Keep it
// pointing at a real main commit for local/test runs that have no BUILD_ID.
export const APP_VERSION = "";
export const BUILD_COMMIT = "2beed4a";
