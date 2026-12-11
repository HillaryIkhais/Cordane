#!/usr/bin/env node
/**
 * Validate manifest.yml against Atlassian's own manifest validator.
 *
 * Uses `@forge/manifest`, run offline. Current Forge CLI schemas accept
 * `app.rovo`, but some legacy packaged validators reject that key before
 * checking anything else. In that single case, validate all legacy fields on
 * a temporary copy without `app.rovo`, then check `app.rovo` explicitly.
 * This is schema compatibility, not a claim that `forge lint` ran.
 *
 * Usage:
 *   node scripts/validate-manifest.js [path/to/manifest.yml]
 */
const fs = require("fs");
const path = require("path");
const { validate } = require("@forge/manifest");

function printErrors(manifestPath, errors) {
  console.error(`Manifest INVALID: ${manifestPath}`);
  for (const e of errors ?? []) {
    console.error(`  [${e.level ?? "error"}] line ${e.line ?? 0}: ${e.message}`);
  }
}

function onlyRejectsAppRovo(errors) {
  return (
    Array.isArray(errors) &&
    errors.length > 0 &&
    errors.every((e) => String(e.message ?? "").includes("app should NOT have additional property 'rovo'"))
  );
}

function appRovoErrors(value) {
  const errors = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) return ["app.rovo must be an object"];
  if (typeof value.tag !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(value.tag)) {
    errors.push("app.rovo.tag must match ^[a-z0-9]+(-[a-z0-9]+)*$");
  }
  if (typeof value.description !== "string" || value.description.trim().length === 0) {
    errors.push("app.rovo.description must be a non-empty string");
  }
  if (
    !Array.isArray(value.keywords) ||
    value.keywords.length === 0 ||
    !value.keywords.every((keyword) => typeof keyword === "string" && keyword.trim().length > 0)
  ) {
    errors.push("app.rovo.keywords must be a non-empty array of non-empty strings");
  }
  return errors;
}

async function validateLegacyWithoutAppRovo(manifestPath, originalResult) {
  const source = fs.readFileSync(manifestPath, "utf8");
  let manifest;
  try {
    const YAML = require("yaml");
    manifest = YAML.parse(source);
  } catch (err) {
    printErrors(manifestPath, originalResult.errors ?? []);
    return false;
  }
  if (!manifest?.app?.rovo) {
    printErrors(manifestPath, originalResult.errors ?? []);
    return false;
  }

  const rovoErrors = appRovoErrors(manifest.app.rovo);
  if (rovoErrors.length > 0) {
    printErrors(manifestPath, rovoErrors.map((message) => ({ message })));
    return false;
  }

  // `validate()` resolves handler + resource paths relative to the manifest.
  const temporaryPath = path.join(
    path.dirname(manifestPath),
    `.cordane-manifest-no-rovo-${process.pid}.yml`
  );
  try {
    const { stringify } = require("yaml");
    const legacyManifest = { ...manifest, app: { ...manifest.app } };
    delete legacyManifest.app.rovo;
    fs.writeFileSync(temporaryPath, stringify(legacyManifest));
    const result = await validate(false, temporaryPath);
    if (!result.success) {
      printErrors(manifestPath, result.errors ?? []);
      return false;
    }
    return true;
  } finally {
    try { fs.unlinkSync(temporaryPath); } catch { /* temporary file absent */ }
  }
}

async function main() {
  const manifestPath = path.resolve(process.argv[2] || "manifest.yml");
  const result = await validate(false, manifestPath);
  if (result.success) {
    console.log(`Manifest OK: ${manifestPath}`);
    return;
  }

  if (onlyRejectsAppRovo(result.errors ?? [])) {
    const legacyAndRovoOk = await validateLegacyWithoutAppRovo(manifestPath, result);
    if (legacyAndRovoOk) {
      console.log(`Manifest OK: ${manifestPath} (legacy validator + explicit app.rovo checks; not forge lint)`);
      return;
    }
  } else {
    printErrors(manifestPath, result.errors ?? []);
  }
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
