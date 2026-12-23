const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { convertFile, findYamlFiles } = require('../src/app');
const { parseDiagnostic } = require('../src/yaml');
const { schemaVersion, validateMigrationOffline } = require('../src/offline');
const { isHelmTemplate } = require('../src/helm');
const { loadConfig } = require('../src/config');

// Keep Git pathspecs, Markdown, and multiline Action outputs literal.
const safePath = /^[A-Za-z0-9_][A-Za-z0-9_.+-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.+-]*)*$/;

function prepare({ root, directory, target, preview }) {
  const version = schemaVersion(target);
  if (!directory || !safePath.test(directory)) throw new Error('Specify a relative manifest directory, e.g. deploy/k8s');
  const base = fs.realpathSync(root);
  const dir = path.join(base, directory);
  if (fs.realpathSync(dir) !== dir) throw new Error('Symlinked input directories are not supported');
  const git = (...args) => execFileSync('git', args, { cwd: base, encoding: 'utf8' });
  if (git('status', '--porcelain', '--untracked-files=no')) throw new Error('Expected a clean checkout');
  const tracked = new Set(git('ls-files', '-z', '--', directory).split('\0'));
  const config = loadConfig(dir);
  const files = findYamlFiles(dir, { ignore: config.ignore });
  const edits = [];
  const skipped = [];
  const warnings = [];
  const failures = [];
  let scanned = 0;
  let malformed = 0;
  for (const file of files) {
    const relative = path.relative(base, file);
    if (!tracked.has(relative)) continue;
    if (!safePath.test(relative)) throw new Error('Unsupported characters in a manifest path');
    scanned++;
    if (isHelmTemplate(fs.readFileSync(file, 'utf8'))) {
      skipped.push([relative, 'Render Helm template separately']);
      continue;
    }
    const result = convertFile(file, { dryRun: true, targetVersion: version });
    if (result.error) {
      const diagnostic = parseDiagnostic(result.error);
      if (diagnostic) {
        malformed++;
        skipped.push([relative, diagnostic.message + (diagnostic.line ? ` at line ${diagnostic.line}` : '')]);
      } else {
        failures.push(`${relative}: cannot read or migrate manifest`);
      }
      continue;
    }
    if (result.events.some(e => e.type === 'manual')) {
      skipped.push([relative, 'Manual migration required']);
      continue;
    }
    if (!result.changed) continue;
    try {
      const checked = validateMigrationOffline(result.originalContent, result.newContent, version);
      for (const issue of checked.warnings) {
        const field = issue.at ? ` at ${issue.at}` : '';
        warnings.push([relative, `Existing schema error in unchanged ${issue.kind}${field} (resource ${issue.resource}, ${issue.keyword})`]);
      }
    } catch {
      failures.push(`${relative}: offline validation failed. Run janos -f ${relative} --target-version ${version} --validate-offline --dry-run for details.`);
      continue;
    }
    const changes = new Set(result.events.filter(e => e.type === 'migrated')
      .map(e => `${e.kind} (${e.from} → ${e.to})`));
    if (result.events.some(e => e.nodeLabels)) changes.add('update deprecated node selectors');
    if (result.events.some(e => e.type === 'selector')) changes.add('infer workload selector');
    edits.push({ relative, file, content: result.newContent, changes: [...changes].join(', ') });
  }
  if (!scanned) throw new Error('No tracked YAML manifests found in the selected directory');
  if (failures.length || malformed === scanned) {
    const diagnostics = skipped.map(([file, note]) => `${file}: ${note}`);
    throw new Error([...failures, ...diagnostics].join('\n'));
  }
  // Withhold all writes on a migration failure, even if earlier files passed.
  if (!preview) {
    for (const edit of edits) fs.writeFileSync(edit.file, edit.content);
  }
  const paths = edits.map(edit => edit.relative);
  const summary = [
    `## Kubernetes ${version} manifest upgrade`, '',
    `${scanned} files scanned · ${paths.length} proposed · ${skipped.length} skipped · ${warnings.length} existing schema errors`, '',
    'Janos checked all edited resources against the bundled target schema. Review the diff and run server dry-run before deployment.',
    '', ...edits.slice(0, 100).map(edit => '- `' + edit.relative + '` — ' + edit.changes),
    ...warnings.slice(0, 100).map(([file, note]) => '- `' + file + '` — ' + note),
    ...skipped.slice(0, 100).map(([file, note]) => '- `' + file + '` — ' + note),
    ...(paths.length > 100 || skipped.length > 100 || warnings.length > 100 ? ['Lists truncated to 100 entries per category.'] : []),
  ].join('\n');
  return { paths, version, skipped, warnings, summary };
}

if (require.main === module) {
  const env = process.env;
  try {
    if (!['true', 'false'].includes(env.JANOS_PREVIEW)) throw new Error('preview must be true or false');
    const preview = env.JANOS_PREVIEW === 'true';
    if (!preview && (!['schedule', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) ||
        env.GITHUB_REF !== 'refs/heads/' + env.JANOS_DEFAULT_BRANCH)) {
      throw new Error('PR writes require a scheduled or manually dispatched run on the default branch');
    }
    const plan = prepare({
      root: env.GITHUB_WORKSPACE, directory: env.JANOS_DIRECTORY, target: env.JANOS_TARGET, preview,
    });
    for (const [file, note] of [...plan.skipped, ...plan.warnings]) {
      console.log(`::warning file=${file}::${note}`);
    }
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, plan.summary + '\n');
    fs.appendFileSync(env.GITHUB_OUTPUT, [
      `count=${plan.paths.length}`, `version=${plan.version}`, `skipped=${plan.skipped.length}`, `warnings=${plan.warnings.length}`,
      'paths<<JANOS_END', ...plan.paths, 'JANOS_END',
      'body<<JANOS_END', plan.summary, 'JANOS_END', '',
    ].join('\n'));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { prepare };
