const { it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { validateOffline } = require('./offline');

const cron = fs.readFileSync(path.join(__dirname, '../examples/cronjob/migrated.yaml'), 'utf8');

it('checks nested fields and types in each bundled schema without leaking values', () => {
  for (const target of ['1.34', 'v1.35.2', '1.36']) {
    assert.equal(validateOffline(cron, target), 1);
    assert.throws(() => validateOffline(cron.replace('restartPolicy:', 'restartPolciy:'), target), /restartPolciy/);
    assert.throws(() => validateOffline(cron.replace('schedule: "0 2 * * *"', 'schedule: 3'), target), /schedule.*string/);
    assert.throws(() => validateOffline('apiVersion: v1\nkind: Secret\ndata: {password: [SECRET_VALUE]}', target),
      error => /password/.test(error.message) && !error.message.includes('SECRET_VALUE'));
  }
});

it('selects by API group, version, kind and target, with no silent fallback', () => {
  const policy = 'apiVersion: admissionregistration.k8s.io/v1\nkind: MutatingAdmissionPolicy\n';
  assert.throws(() => validateOffline(policy, '1.35'), /no offline schema/);
  assert.equal(validateOffline(policy, '1.36'), 1);
  assert.throws(() => validateOffline(cron, '1.37'), /--target-version/);
  assert.throws(() => validateOffline(cron.replace('batch/v1', 'custom.example/v1'), '1.36'), /no offline schema/);
  assert.throws(() => validateOffline('apiVersion: v1\nkind: List\nitems:\n- kind: ConfigMap\n  apiVersion: v1\n- kind: Pod\n  apiVersion: v1\n  spec: {}', '1.36'), /resource 2.*containers/);
});

it('validates changed and unchanged files before writing through the CLI', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'janos-offline-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'job.yaml');
  const run = (...args) => spawnSync(process.execPath, [
    path.join(__dirname, '../bin/janos.js'), '-f', file, '--validate-offline', ...args,
  ], { encoding: 'utf8', env: { ...process.env, PATH: dir } });
  for (const api of ['batch/v1', 'batch/v1beta1']) {
    const bad = cron.replace('batch/v1', api).replace('jobTemplate:', 'jobTemplte:');
    fs.writeFileSync(file, bad);
    const result = run('--target-version', '1.36');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /jobTemplate|jobTemplte/);
    assert.equal(fs.readFileSync(file, 'utf8'), bad);
  }
  fs.writeFileSync(file, cron.replace('batch/v1', 'batch/v1beta1'));
  assert.equal(run().status, 1);
  assert.equal(run('--target-version', '1.36', '--check').status, 1);
  assert.match(fs.readFileSync(file, 'utf8'), /batch\/v1beta1/);
  assert.equal(run('--target-version', '1.36').status, 0);
  assert.equal(run('--target-version', '1.36', '--check').status, 0);
});

it('only tolerates a known schema violation on an identical resource at the same position', () => {
  const { validateMigrationOffline } = require('./offline');
  const config = 'apiVersion: v1\nkind: ConfigMap\ndata: 42\n';
  const before = config + '---\n' + cron.replace('batch/v1', 'batch/v1beta1');
  const after = config + '---\n' + cron;
  const check = candidate => validateMigrationOffline(before, candidate, '1.36');
  assert.equal(check(after).warnings.length, 1);
  assert.throws(() => validateOffline(after, '1.36'), /ConfigMap/);
  assert.throws(() => check(after.replace('42', '43')), /ConfigMap/);
  assert.throws(() => check(after.replace('schedule:', 'typo:')), /CronJob/);
  assert.throws(() => check(cron + '---\n' + config), /ConfigMap/);
  assert.throws(() => check(cron), /number of resources/);
  const unknown = 'apiVersion: vendor.io/v1\nkind: Widget\n---\n';
  assert.throws(() => validateMigrationOffline(unknown + before, unknown + after, '1.36'), /no offline schema/);
});
