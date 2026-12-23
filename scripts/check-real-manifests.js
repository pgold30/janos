// Optional integration suite. Fetch only pinned sources and never run upstream code.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { prepare } = require('../upgrade-pr/prepare');
const { findYamlFiles } = require('../src/app');
const { auditFiles } = require('../src/audit');
const { validateOffline } = require('../src/offline');
const { parseDocuments } = require('../src/yaml');

const suites = [
  // directory, YAML files, audit findings, parse errors, edits, existing schema errors
  ['GoogleCloudPlatform/microservices-demo', '097f332bca595d1fa12c1550cf993467bbf5dab3', [
    ['kubernetes-manifests', 12, 0, 0, 0, 0],
  ]],
  ['microservices-demo/microservices-demo', '9dff06fae4981921caec6a62393a6ebfce4b3e3f', [
    ['deploy/kubernetes/manifests', 29, 0, 0, 0, 0],
  ]],
  ['kubernetes-sigs/metrics-server', 'd1f4f6fc09cd3134e8ea5ba4e0bd2db4e8002ed8', [
    ['deploy', 12, 7, 0, 7, 0],
  ]],
  ['kubernetes/ingress-nginx', '12150e318b972a03fb49d827e6cabb8ef62247ef', [
    ['deploy/static', 11, 6, 0, 6, 4],
  ]],
  ['kubernetes/examples', '22934a040acbb0c0aa103023ccbd871507bf17f6', [
    ['web', 18, 0, 0, 0, 0],
    ['databases', 6, 0, 0, 0, 0],
    ['_archived', 208, 11, 5, 9, 0],
  ]],
];

const target = '1.36';
const parse = text => parseDocuments(text).map(doc => doc.toJS());

function verifyFile(root, git, file) {
  const source = git('show', 'HEAD:' + file);
  const output = fs.readFileSync(path.join(root, file), 'utf8');
  const before = parse(source);
  const after = parse(output);
  assert.equal(after.length, before.length);
  let edits = 0;
  after.forEach((doc, i) => {
    const old = before[i];
    if (old?.apiVersion === doc?.apiVersion) {
      assert.deepEqual(doc, old);
      return;
    }
    assert.equal(doc.kind, old.kind);
    assert.deepEqual(doc.metadata, old.metadata);
    assert.equal(validateOffline(JSON.stringify(doc), target), 1);
    edits++;
  });
  assert.equal(edits, 1, file);
  try {
    validateOffline(output, target);
    return 0;
  } catch (error) {
    assert.match(error.message, /ConfigMap.*\/data/);
    assert.throws(() => validateOffline(source, target), /ConfigMap.*\/data/);
    return 1;
  }
}

for (const [repo, revision, cases] of suites) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'janos-field-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  try {
    git('init', '-q');
    git('fetch', '-q', '--depth=1', `https://github.com/${repo}.git`, revision);
    git('checkout', '-q', '--detach', revision);
    assert.equal(git('rev-parse', 'HEAD').trim(), revision);
    for (const [directory, files, findings, errors, edits, existing] of cases) {
      const options = { root, directory, target };
      const paths = findYamlFiles(path.join(root, directory));
      assert.equal(paths.length, files);
      const audit = auditFiles(paths, { targetVersion: target });
      assert.equal(audit.deprecatedCount, findings);
      assert.equal(audit.errors?.length || 0, errors);
      const plan = prepare({ ...options, preview: true });
      assert.equal(git('status', '--porcelain'), '');
      assert.equal(plan.paths.length, edits);
      assert.equal(plan.warnings.length, existing);
      assert.equal(plan.skipped.filter(([, reason]) => reason.startsWith('Invalid YAML')).length, errors);
      assert.deepEqual(prepare({ ...options, preview: false }), plan);
      const changed = git('diff', '--name-only', '-z').split('\0').filter(Boolean);
      assert.deepEqual(changed.sort(), [...plan.paths].sort());
      assert.equal(changed.reduce((n, file) => n + verifyFile(root, git, file), 0), existing);
      if (edits) {
        git('-c', 'user.name=Janos fixture', '-c', 'user.email=test@example.com',
          '-c', 'commit.gpgsign=false', 'commit', '-qam', 'Temporary migration test');
      }
      assert.deepEqual(prepare({ ...options, preview: true }).paths, []);
      assert.equal(git('status', '--porcelain'), '');
      console.log(`${repo}/${directory}  ${files} files, ${edits} validated edits, ${existing} existing errors, ${errors} malformed`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
