// Maintainer-only refresh. Runtime validation never downloads schema files.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { gzipSync } = require('node:zlib');

const revision = 'd1c4696e4196b30341bd6831f1eaead0585ce936';
for (const minor of ['1.34', '1.35', '1.36']) {
  const url = `https://raw.githubusercontent.com/yannh/kubernetes-json-schema/${revision}/v${minor}.0-standalone-strict/_definitions.json`;
  const source = execFileSync('curl', ['-fsSL', url], { maxBuffer: 16 * 1024 * 1024 });
  const { definitions } = JSON.parse(source);
  const data = JSON.stringify({ definitions }, (key, value) =>
    key === 'description' && typeof value === 'string' ? undefined : value);
  fs.writeFileSync(path.join(__dirname, '../src/schemas', minor + '.json.gz'), gzipSync(data, { level: 9 }));
}
