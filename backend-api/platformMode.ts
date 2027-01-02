// @ts-nocheck
// Platform mode: `selfhosted` (default) or `paas`, shown to people as "hosted
// mode". The mode is a safety posture for instances that strangers can sign up
// to. It never decides limits: those come from limits.ts in both modes.

function getPlatformMode(env = process.env) {
  return (
    String(env.PLATFORM_MODE || "")
      .trim()
      .toLowerCase() || "selfhosted"
  );
}

function isHostedMode(env = process.env) {
  return getPlatformMode(env) === "paas";
}

module.exports = { getPlatformMode, isHostedMode };
