# Bundled Kubernetes schemas

Source: [yannh/kubernetes-json-schema](https://github.com/yannh/kubernetes-json-schema/tree/d1c4696e4196b30341bd6831f1eaead0585ce936), Apache 2.0. See the accompanying LICENSE. These are community conversions of Kubernetes OpenAPI schemas.

Janos uses the strict standalone definitions for v1.34.0, v1.35.0 and v1.36.0. The maintainer script removes description strings, retains the definitions and references, and compresses the result. Run `node scripts/build-schemas.js` from the repository root with curl and network access to reproduce the bundles. Runtime validation never refreshes these files.

When adding a minor, update the pinned source, build list, runtime allowlist, tests, Action help and README together. Check the upstream license and run the offline tests before committing the new snapshot.
