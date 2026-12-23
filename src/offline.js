const fs = require('node:fs');
const { isDeepStrictEqual } = require('node:util');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const Ajv = require('ajv');
const yaml = require('./yaml');

const supported = ['1.34', '1.35', '1.36'];
const cache = new Map();

function schemaVersion(target) {
  const match = /^v?(1\.\d+)(?:\.\d+)?$/.exec(String(target));
  if (!match || !supported.includes(match[1])) {
    throw new Error(`Offline validation requires --target-version ${supported.join(', ')} (minor snapshots only).`);
  }
  return match[1];
}

function loadSchemas(version) {
  if (cache.has(version)) return cache.get(version);
  const file = path.join(__dirname, 'schemas', version + '.json.gz');
  const schema = JSON.parse(gunzipSync(fs.readFileSync(file)));
  // Kubernetes uses OpenAPI extensions and recursive definitions. Keep refs shared.
  const ajv = new Ajv({ strict: false, inlineRefs: false, ownProperties: true, validateFormats: false });
  ajv.addSchema(schema, 'kubernetes');
  const index = new Map();
  for (const [name, definition] of Object.entries(schema.definitions)) {
    for (const { group, version: api, kind } of definition['x-kubernetes-group-version-kind'] || []) {
      const key = [group, api, kind].filter(Boolean).join('/');
      index.set(key, 'kubernetes#/definitions/' + name);
    }
  }
  const result = { ajv, index };
  cache.set(version, result);
  return result;
}

function* manifestResources(content) {
  for (const root of yaml.parseDocuments(content)) {
    if (root.contents == null || root.contents.value === null) continue;
    if (root.get('kind') === 'List' && root.get('apiVersion') !== 'v1') {
      throw new Error('Offline validation requires apiVersion: v1 for List resources.');
    }
    for (const item of yaml.resources(root)) {
      yield yaml.toPlainObject(item);
    }
  }
}

function validateResources(content, target, original) {
  const version = schemaVersion(target);
  const { ajv, index } = loadSchemas(version);
  const before = original === undefined ? null : [...manifestResources(original)];
  const after = [...manifestResources(content)];
  if (before && before.length !== after.length) {
    throw new Error('Migration changed the number of resources.');
  }
  const warnings = [];
  for (const [i, resource] of after.entries()) {
    const { apiVersion, kind } = resource || {};
    const label = `Kubernetes ${version}, resource ${i + 1}`;
    if (typeof apiVersion !== 'string' || typeof kind !== 'string' || kind.includes('/')) {
      throw new Error(`${label}: expected apiVersion and kind.`);
    }
    const ref = index.get(`${apiVersion}/${kind}`);
    if (!ref) throw new Error(`${label}: no offline schema for ${apiVersion} ${kind}.`);
    const check = ajv.getSchema(ref);
    if (!check(resource)) {
      // Compare parsed values, never just error text. A different invalid object,
      // even at the same path with the same error, must still block the batch.
      if (before && isDeepStrictEqual(resource, before[i])) {
        // Paths may contain user-defined keys. Limit what reaches Markdown and CI commands.
        const { instancePath, keyword } = check.errors[0];
        const at = /^[/A-Za-z0-9_.-]{1,120}$/.test(instancePath) ? instancePath : '';
        warnings.push({ resource: i + 1, kind, keyword, at });
        continue;
      }
      const { instancePath, message, params } = check.errors[0];
      const field = params.additionalProperty || params.missingProperty;
      throw new Error(`${label} (${kind}) ${instancePath || '/'}: ${message}${field ? ' (' + field + ')' : ''}`);
    }
  }
  return { count: after.length, warnings };
}

function validateOffline(content, target) {
  return validateResources(content, target).count;
}

function validateMigrationOffline(original, candidate, target) {
  if (typeof original !== 'string') throw new Error('Expected the original YAML for comparison.');
  return validateResources(candidate, target, original);
}

module.exports = { validateOffline, validateMigrationOffline, schemaVersion };
