const { it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { prepare } = require('./prepare');

const cron = fs.readFileSync(path.join(__dirname, '../examples/cronjob/legacy.yaml'), 'utf8');
const manual = 'apiVersion: policy/v1beta1\nkind: PodDisruptionBudget\nspec: {selector: {}}\n';

function checkout(t, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'janos-pr-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  fs.mkdirSync(path.join(root, 'deploy'));
  for (const [file, content] of Object.entries({ 'a.yaml': cron, ...extra })) {
    fs.writeFileSync(path.join(root, 'deploy', file), content);
  }
  git('add', 'deploy');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
  return { git, options: { root, directory: 'deploy', target: '1.36', preview: false } };
}

it('previews, skips manual and template files, writes only tracked candidates and converges', t => {
  const { git, options } = checkout(t, { 'mixed.yaml': cron + '---\n' + manual, 'chart.yml': cron + '# {{ .Values.tag }}' });
  fs.writeFileSync(path.join(options.root, 'deploy/untracked.yaml'), cron);
  const plan = prepare({ ...options, preview: true });
  assert.equal(plan.skipped.length, 2);
  assert.deepEqual(plan.paths, ['deploy/a.yaml']);
  assert.equal(git('diff'), '');
  prepare(options);
  assert.equal(git('diff', '--name-only').trim(), 'deploy/a.yaml');
  assert.match(git('diff'), /\+apiVersion: batch\/v1\n/);
  assert.throws(() => prepare(options), /clean checkout/);
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qam', 'upgrade');
  assert.deepEqual(prepare(options).paths, []);
});

it('rejects invalid batches and paths before changing any files', t => {
  const { git, options } = checkout(t, { 'z.yaml': cron.replace('schedule:', 'typo:') });
  assert.throws(() => prepare(options), /z.yaml: offline validation failed/);
  assert.equal(git('diff'), '');
  assert.throws(() => prepare({ ...options, directory: '../other' }), /relative/);
  fs.symlinkSync('deploy', path.join(options.root, 'alias'));
  assert.throws(() => prepare({ ...options, directory: 'alias' }), /Symlink/);
});

it('emits action outputs and refuses writes from pull request events', t => {
  const { git, options } = checkout(t);
  const env = {
    ...process.env, GITHUB_WORKSPACE: options.root, GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_REF: 'refs/heads/main', JANOS_DEFAULT_BRANCH: 'main', JANOS_DIRECTORY: 'deploy',
    JANOS_TARGET: '1.36', GITHUB_OUTPUT: path.join(options.root, 'outputs'),
    GITHUB_STEP_SUMMARY: path.join(options.root, 'summary'),
  };
  const run = () => spawnSync(process.execPath, [path.join(__dirname, 'prepare.js')], { env, encoding: 'utf8' });
  env.JANOS_PREVIEW = 'false';
  assert.equal(run().status, 1);
  env.JANOS_PREVIEW = 'true';
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(fs.readFileSync(env.GITHUB_OUTPUT, 'utf8'), /paths<<JANOS_END\ndeploy\/a.yaml\nJANOS_END/);
  assert.equal(git('diff'), '');
  env.GITHUB_EVENT_NAME = 'schedule';
  env.JANOS_PREVIEW = 'false';
  assert.equal(run().status, 0);
  assert.equal(git('diff', '--name-only').trim(), 'deploy/a.yaml');
});
