#!/usr/bin/env node
/**
 * Validate manifest.yml against Atlassian's own manifest validator.
 *
 * Uses `@forge/manifest`, the package the Forge CLI uses, run offline.
 *
 * Usage:
 *   node scripts/validate-manifest.js [path/to/manifest.yml]
 */
const path = require("path");
const { validate } = require("@forge/manifest");

async function main() {
  const manifestPath = path.resolve(process.argv[2] || "manifest.yml");
  const result = await validate(false, manifestPath);
  if (!result.success) {
    console.error(`Manifest INVALID: ${manifestPath}`);
    for (const e of result.errors ?? []) {
      console.error(`  [${e.level ?? "error"}] line ${e.line ?? 0}: ${e.message}`);
    }
    process.exit(1);
  }
  console.log(`Manifest OK: ${manifestPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
