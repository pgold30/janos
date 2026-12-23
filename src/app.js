/**
 * Copyright 2021-2026, Pablo Loschi
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

const fs = require('fs');
const path = require('path');

const yaml = require('./yaml');
const { validateOffline, schemaVersion } = require('./offline');
const migration = require('./migration');
const cli = require('./cli');
const audit = require('./audit');
const helm = require('./helm');
const kustomize = require('./kustomize');
const cluster = require('./cluster');
const config = require('./config');
const { convertIngressToGateway } = require('./gateway');

function globToRegExp(pattern) {
  let clean = pattern.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  const escaped = clean
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '__DOUBLE_STAR__')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/__DOUBLE_STAR__/g, '.*');
  return new RegExp(`^${escaped}$`);
}

function loadIgnorePatterns(targetDir, extraIgnore) {
  const patterns = ['.git', 'node_modules', '_helpers.tpl', 'NOTES.txt'];
  const ignoreFile = path.join(targetDir, '.janosignore');
  if (fs.existsSync(ignoreFile)) {
    try {
      const lines = fs.readFileSync(ignoreFile, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#')) {
          patterns.push(trimmed);
        }
      }
    } catch {}
  }
  if (extraIgnore) {
    extraIgnore.split(',').forEach((p) => {
      const trimmed = p.trim();
      if (trimmed) patterns.push(trimmed);
    });
  }
  return patterns;
}

function shouldIgnore(entryName, relPath, patterns) {
  const normRel = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const segments = normRel.split('/');
  for (const rawPattern of patterns) {
    const pattern = rawPattern.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
    if (!pattern) continue;
    if (pattern.includes('*') || pattern.includes('?')) {
      const regex = globToRegExp(pattern);
      if (regex.test(normRel) || (!pattern.includes('/') && regex.test(entryName))) {
        return true;
      }
    } else if (pattern.includes('/')) {
      if (normRel === pattern || normRel.startsWith(pattern + '/')) {
        return true;
      }
    } else if (entryName === pattern || segments.includes(pattern)) {
      return true;
    }
  }
  return false;
}

function findYamlFiles(targetDir, options = {}) {
  const results = [];
  const ignorePatterns = loadIgnorePatterns(targetDir, options.ignore);

  function walk(current) {
    const entries = fs.readdirSync(current, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.janosignore') {
        continue;
      }
      const fullPath = path.join(current, entry.name);
      const relPath = path.relative(targetDir, fullPath);
      if (shouldIgnore(entry.name, relPath, ignorePatterns)) {
        continue;
      }
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (ext === '.yaml' || ext === '.yml') {
          results.push(fullPath);
        }
      }
    }
  }

  walk(targetDir);
  return results.sort();
}

function createUnifiedDiff(oldStr, newStr, filename = '') {
  const a = oldStr.split(/\r?\n/);
  const b = newStr.split(/\r?\n/);

  if (oldStr === newStr) return null;

  const out = [];
  out.push(`\x1b[1m--- a/${filename}\x1b[0m`);
  out.push(`\x1b[1m+++ b/${filename}\x1b[0m`);

  const n = a.length;
  const m = b.length;

  // Guard memory on huge multi-thousand-line files by falling back to a simple line diff
  if (n * m > 4_000_000) {
    const maxLen = Math.max(n, m);
    for (let k = 0; k < maxLen; k++) {
      if (a[k] !== b[k]) {
        if (k < n) out.push(`\x1b[31m- ${a[k]}\x1b[0m`);
        if (k < m) out.push(`\x1b[32m+ ${b[k]}\x1b[0m`);
      }
    }
    return out.join('\n');
  }

  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      if (a[i] === b[j]) {
        dp[i + 1][j + 1] = dp[i][j] + 1;
      } else {
        dp[i + 1][j + 1] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const edits = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
      edits.push({ type: 'common', line: a[i - 1] });
      i--;
      j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      edits.push({ type: 'added', line: b[j - 1] });
      j--;
    } else if (i > 0 && (j === 0 || dp[i][j - 1] < dp[i - 1][j])) {
      edits.push({ type: 'removed', line: a[i - 1] });
      i--;
    }
  }
  edits.reverse();

  edits.forEach((e) => {
    if (e.type === 'added') out.push(`\x1b[32m+ ${e.line}\x1b[0m`);
    else if (e.type === 'removed') out.push(`\x1b[31m- ${e.line}\x1b[0m`);
  });

  return out.join('\n');
}

function hasMigrationChanges(events) {
  return events.some((event) => event.type === 'migrated' || event.type === 'selector');
}

function needsManualMigration(events) {
  return events.some((event) => event.type === 'manual');
}

function reportManualMigrations(events) {
  for (const event of events) {
    if (event.type === 'manual') console.error(`Manual migration required: ${event.message}`);
  }
}

function convertFile(filePath, options = {}) {
  const events = [];
  const reporter = (event) => events.push(event);

  try {
    const originalContent = fs.readFileSync(filePath, 'utf8');

    if ((options.validate || options.validateOffline) && (options.ingressToGateway || helm.isHelmTemplate(originalContent) || filePath.endsWith('.tpl'))) {
      throw new Error('Validation requires plain YAML migration. Render templates or validate generated Gateway resources separately.');
    }

    // If file contains Go template directives {{ ... }}, use Helm template migrator
    if (helm.isHelmTemplate(originalContent)) {
      const res = helm.migrateHelmTemplate(originalContent, options);
      if (res.changed) {
        if (options.diff && !options.interactive) {
          const diff = createUnifiedDiff(originalContent, res.content, filePath);
          if (diff) console.log(diff + '\n');
        }
        if (!options.dryRun && !options.check && !options.interactive) {
          fs.writeFileSync(filePath, res.content, 'utf8');
        }
      }
      return {
        filePath,
        changed: res.changed,
        events: res.events,
        newContent: res.content,
        originalContent,
        error: null,
      };
    }

    let docs;
    try {
      docs = yaml.parseDocuments(originalContent);
    } catch (parseErr) {
      if (helm.isHelmTemplate(originalContent) || filePath.endsWith('.tpl')) {
        const res = helm.migrateHelmTemplate(originalContent, options);
        return {
          filePath,
          changed: res.changed,
          events: res.events,
          newContent: res.content,
          originalContent,
          error: null,
        };
      }
      throw parseErr;
    }

    if (!docs || docs.length === 0) {
      return { filePath, changed: false, events: [], newContent: originalContent, originalContent, error: null };
    }

    // Ingress to Gateway API mode
    if (options.ingressToGateway) {
      const generated = [];
      for (const docNode of docs) {
        const plain = yaml.toPlainObject(docNode);
        if (plain && plain.kind === 'Ingress') {
          const routes = convertIngressToGateway(plain, {
            generateGateway: options.generateGateway,
            annotate: options.annotate || options.stamp,
            reporter,
          });
          generated.push(...routes);
        }
      }

      if (generated.length > 0) {
        const newContent = yaml.dumpDocuments(generated);
        const targetOut = options.out || filePath.replace(/\.ya?ml$/, '.gateway.yaml');
        if (path.resolve(targetOut) === path.resolve(filePath)) {
          throw new Error('Gateway output path must differ from the source Ingress file');
        }
        const changed = !fs.existsSync(targetOut) || fs.readFileSync(targetOut, 'utf8') !== newContent;
        if (changed && !options.dryRun && !options.check && !options.interactive) {
          fs.writeFileSync(targetOut, newContent, 'utf8');
        }
        if (changed) {
          events.push({ type: 'migrated', message: `Converted Ingress to Gateway API -> ${targetOut}` });
        }
        return {
          filePath,
          outPath: targetOut,
          changed,
          events,
          newContent,
          originalContent,
          error: null,
        };
      }
      return { filePath, changed: false, events, newContent: originalContent, originalContent, error: null };
    }

    const migratedDocs = migration.parseDocs(docs, {
      reporter,
      targetVersion: options.targetVersion,
      annotate: options.annotate || options.stamp,
      annotateInline: options.annotateInline || options['annotate-inline'],
      includeEcosystem: options.includeEcosystem,
      customRules: options.customRules,
    });
    const changed = hasMigrationChanges(events);
    const newContent = changed ? yaml.dumpMigration(migratedDocs, originalContent, options) : originalContent;

    if (options.validateOffline && needsManualMigration(events)) {
      throw new Error(events.filter(event => event.type === 'manual').map(event => event.message).join('\n'));
    }
    if (options.validateOffline) {
      const count = validateOffline(newContent, options.targetVersion);
      events.push({ type: 'validated', mode: 'offline', message: `Offline schema validation passed for ${count} resource(s)` });
    }

    if (changed) {
      if (options.diff && !options.interactive) {
        const diff = createUnifiedDiff(originalContent, newContent, filePath);
        if (diff) {
          console.log(diff + '\n');
        }
      }

      if (options.validate) {
        const validation = cluster.validateManifestServerDryRun(newContent, options);
        if (!validation.ok) {
          return {
            filePath,
            changed,
            events,
            newContent,
            originalContent,
            error: new Error(`Server dry-run validation failed: ${validation.error}`),
          };
        }
        events.push({ type: 'validated', mode: 'server', message: 'Server dry-run validation passed (kubectl apply --dry-run=server)' });
      }

      if (!options.dryRun && !options.check && !options.interactive) {
        fs.writeFileSync(filePath, newContent, 'utf8');
      }
    }

    return { filePath, changed, events, newContent, originalContent, error: null };
  } catch (err) {
    return { filePath, changed: false, events: [], error: err };
  }
}

function handleStdin(args) {
  let content = '';
  try {
    content = fs.readFileSync(0, 'utf8');
  } catch (err) {
    console.error(`\x1b[31mError reading from STDIN:\x1b[0m ${err.message}`);
    process.exitCode = 1;
    return;
  }

  if (!content || !content.trim()) {
    if (!args.quiet) console.error('Empty STDIN stream received.');
    return;
  }

  if (args.audit) {
    let auditRes;
    try {
      auditRes = audit.auditContent(content, 'STDIN', args);
    } catch (err) {
      console.error(`\x1b[31mError auditing STDIN:\x1b[0m ${err.message}`);
      process.exitCode = 1;
      return;
    }
    const report = {
      filesScanned: 1,
      documentsScanned: auditRes.documentsScanned,
      deprecatedCount: auditRes.items.length,
      items: auditRes.items,
    };
    const output = audit.formatReport(report, args.format);
    if (args.outputFile) {
      fs.writeFileSync(args.outputFile, output, 'utf8');
      if (!args.quiet) console.error(`Audit report written to: ${args.outputFile}`);
    } else {
      console.log(output);
    }

    if (args.annotations && !['json', 'sarif'].includes((args.format || '').toLowerCase())) {
      const annotations = audit.formatGitHubAnnotations(report);
      if (annotations) console.log(annotations);
    }

    if (process.env.GITHUB_STEP_SUMMARY && (args.format === 'markdown' || args.format === 'md')) {
      try {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, output + '\n');
      } catch {}
    }

    if (args.check && audit.shouldFailAudit(report, args)) {
      process.exitCode = 1;
    }
    return;
  }

  try {
    if (helm.isHelmTemplate(content)) {
      const res = helm.migrateHelmTemplate(content, args);
      const needsWork = res.changed || needsManualMigration(res.events);
      reportManualMigrations(res.events);
      if (args.diff) {
        const diff = createUnifiedDiff(content, res.content, 'STDIN');
        if (diff) console.log(diff);
        if (args.check && needsWork) process.exitCode = 1;
        return;
      }
      if (args.check) {
        if (needsWork) process.exitCode = 1;
        return;
      }
      process.stdout.write(res.content);
      return;
    }

    const docs = yaml.parseDocuments(content);
    const events = [];
    const reporter = (e) => events.push(e);

    if (args.ingressToGateway) {
      const generated = [];
      for (const docNode of docs) {
        const plain = yaml.toPlainObject(docNode);
        if (plain && plain.kind === 'Ingress') {
          generated.push(
            ...convertIngressToGateway(plain, {
              generateGateway: args.generateGateway,
              annotate: args.annotate || args.stamp,
              reporter,
            }),
          );
        }
      }
      const newContent = generated.length > 0 ? yaml.dumpDocuments(generated) : content;
      if (args.diff) {
        const diff = createUnifiedDiff(content, newContent, 'STDIN');
        if (diff) console.log(diff);
        if (args.check && generated.length > 0) process.exitCode = 1;
        return;
      }
      if (args.check) {
        if (generated.length > 0) process.exitCode = 1;
        return;
      }
      process.stdout.write(newContent);
      return;
    }

    const migratedDocs = migration.parseDocs(docs, {
      reporter,
      targetVersion: args.targetVersion,
      annotate: args.annotate || args.stamp,
      annotateInline: args.annotateInline || args['annotate-inline'],
      includeEcosystem: args.includeEcosystem,
      customRules: args.customRules,
    });
    const changed = hasMigrationChanges(events);
    const needsWork = changed || needsManualMigration(events);
    const newContent = changed ? yaml.dumpMigration(migratedDocs, content, args) : content;
    reportManualMigrations(events);

    if (args.diff) {
      const diff = createUnifiedDiff(content, newContent, 'STDIN');
      if (diff) console.log(diff);
      if (args.check && needsWork) {
        process.exitCode = 1;
      }
      return;
    }

    if (args.check) {
      if (needsWork) {
        process.exitCode = 1;
      }
      return;
    }

    process.stdout.write(newContent);

    if (!args.quiet && changed) {
      console.error(`\nMigrated ${events.filter((event) => event.type === 'migrated').length} resource(s) from STDIN.`);
    }
  } catch (err) {
    console.error(`\x1b[31mError processing STDIN stream:\x1b[0m ${err.message}`);
    process.exitCode = 1;
  }
}

function handleHelmChart(args) {
  if (!helm.isHelmInstalled()) {
    console.error('\x1b[31mError:\x1b[0m "helm" command not found in PATH. Install Helm (https://helm.sh) to render and audit charts.');
    process.exitCode = 1;
    return;
  }

  if (!fs.existsSync(args.chart)) {
    console.error(`\x1b[31mError:\x1b[0m Helm chart path does not exist: ${args.chart}`);
    process.exitCode = 1;
    return;
  }

  if (!args.quiet) {
    console.error(`Rendering Helm chart at "${args.chart}"...`);
  }

  let renderedYaml;
  try {
    renderedYaml = helm.renderChart(args.chart, {
      values: args.values,
      kubeVersion: args.targetVersion,
    });
  } catch (err) {
    console.error(`\x1b[31mError:\x1b[0m ${err.message}`);
    process.exitCode = 1;
    return;
  }

  if (args.audit) {
    const auditRes = audit.auditContent(renderedYaml, path.basename(args.chart), args);
    const report = {
      filesScanned: 1,
      documentsScanned: auditRes.documentsScanned,
      deprecatedCount: auditRes.items.length,
      items: auditRes.items,
    };
    const output = audit.formatReport(report, args.format);
    if (args.outputFile) {
      fs.writeFileSync(args.outputFile, output, 'utf8');
      if (!args.quiet) console.error(`Audit report written to: ${args.outputFile}`);
    } else {
      console.log(output);
    }

    if (args.annotations && !['json', 'sarif'].includes((args.format || '').toLowerCase())) {
      const annotations = audit.formatGitHubAnnotations(report);
      if (annotations) console.log(annotations);
    }

    if (process.env.GITHUB_STEP_SUMMARY && (args.format === 'markdown' || args.format === 'md')) {
      try {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, output + '\n');
      } catch {}
    }

    if (args.check && audit.shouldFailAudit(report, args)) {
      process.exitCode = 1;
    }
    return;
  }

  const docs = yaml.parseDocuments(renderedYaml);
  const events = [];
  const reporter = (e) => events.push(e);
  const migratedDocs = migration.parseDocs(docs, {
    reporter,
    targetVersion: args.targetVersion,
    annotate: args.annotate || args.stamp,
    annotateInline: args.annotateInline || args['annotate-inline'],
    includeEcosystem: args.includeEcosystem,
    customRules: args.customRules,
  });
  const changed = hasMigrationChanges(events);
  const needsWork = changed || needsManualMigration(events);
  const newContent = changed ? yaml.dumpDocuments(migratedDocs) : renderedYaml;
  reportManualMigrations(events);

  if (args.diff) {
    const diff = createUnifiedDiff(renderedYaml, newContent, `Chart: ${path.basename(args.chart)}`);
    if (diff) console.log(diff);
    if (args.check && needsWork) {
      process.exitCode = 1;
    }
    return;
  }

  if (args.check) {
    if (needsWork) process.exitCode = 1;
    return;
  }

  if (args.out && !args.dryRun) {
    fs.writeFileSync(args.out, newContent, 'utf8');
    if (!args.quiet) console.error(`Rendered and migrated chart saved to: ${args.out}`);
  } else {
    process.stdout.write(newContent);
  }
}

function handleKustomize(args) {
  if (!kustomize.isKustomizeAvailable()) {
    console.error('\x1b[31mError:\x1b[0m Neither "kustomize" nor "kubectl" was found in PATH. Install Kustomize or kubectl to render Kustomize directories.');
    process.exitCode = 1;
    return;
  }

  if (!fs.existsSync(args.kustomize)) {
    console.error(`\x1b[31mError:\x1b[0m Kustomize path does not exist: ${args.kustomize}`);
    process.exitCode = 1;
    return;
  }

  if (!args.quiet && !['json', 'sarif'].includes((args.format || '').toLowerCase())) {
    console.error(`Rendering Kustomize directory at "${args.kustomize}"...`);
  }

  let renderedYaml;
  try {
    renderedYaml = kustomize.renderKustomize(args.kustomize);
  } catch (err) {
    console.error(`\x1b[31mError:\x1b[0m ${err.message}`);
    process.exitCode = 1;
    return;
  }

  if (args.audit) {
    const auditRes = audit.auditContent(renderedYaml, path.basename(args.kustomize), args);
    const report = {
      filesScanned: 1,
      documentsScanned: auditRes.documentsScanned,
      deprecatedCount: auditRes.items.length,
      items: auditRes.items,
    };
    const output = audit.formatReport(report, args.format);
    if (args.outputFile) {
      fs.writeFileSync(args.outputFile, output, 'utf8');
      if (!args.quiet) console.error(`Audit report written to: ${args.outputFile}`);
    } else {
      console.log(output);
    }

    if (args.annotations && !['json', 'sarif'].includes((args.format || '').toLowerCase())) {
      const annotations = audit.formatGitHubAnnotations(report);
      if (annotations) console.log(annotations);
    }

    if (process.env.GITHUB_STEP_SUMMARY && (args.format === 'markdown' || args.format === 'md')) {
      try {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, output + '\n');
      } catch {}
    }

    if (args.check && audit.shouldFailAudit(report, args)) {
      process.exitCode = 1;
    }
    return;
  }

  const docs = yaml.parseDocuments(renderedYaml);
  const events = [];
  const reporter = (e) => events.push(e);
  const migratedDocs = migration.parseDocs(docs, {
    reporter,
    targetVersion: args.targetVersion,
    annotate: args.annotate || args.stamp,
    annotateInline: args.annotateInline || args['annotate-inline'],
    includeEcosystem: args.includeEcosystem,
    customRules: args.customRules,
  });
  const changed = hasMigrationChanges(events);
  const needsWork = changed || needsManualMigration(events);
  const newContent = changed ? yaml.dumpDocuments(migratedDocs) : renderedYaml;
  reportManualMigrations(events);

  if (args.diff) {
    const diff = createUnifiedDiff(renderedYaml, newContent, `Kustomize: ${path.basename(args.kustomize)}`);
    if (diff) console.log(diff);
    if (args.check && needsWork) {
      process.exitCode = 1;
    }
    return;
  }

  if (args.check) {
    if (needsWork) process.exitCode = 1;
    return;
  }

  if (args.out && !args.dryRun) {
    fs.writeFileSync(args.out, newContent, 'utf8');
    if (!args.quiet) console.error(`Rendered and migrated Kustomize output saved to: ${args.out}`);
  } else {
    process.stdout.write(newContent);
  }
}

function handleCluster(args) {
  if (!cluster.isKubectlInstalled()) {
    console.error('\x1b[31mError:\x1b[0m "kubectl" CLI not found in PATH. Install kubectl (https://kubernetes.io/docs/tasks/tools/) to query active clusters.');
    process.exitCode = 1;
    return;
  }

  if (!args.quiet && !['json', 'sarif'].includes((args.format || '').toLowerCase())) {
    const nsMsg = args.namespace ? `in namespace "${args.namespace}"` : 'across all namespaces';
    console.error(`Connecting to Kubernetes cluster via kubectl (${nsMsg})...`);
  }

  let liveYaml;
  try {
    liveYaml = cluster.fetchClusterManifests(args);
  } catch (err) {
    console.error(`\x1b[31mError querying cluster:\x1b[0m ${err.message}`);
    process.exitCode = 1;
    return;
  }

  // By default in cluster mode, perform audit unless --diff or --out is explicitly requested
  if (args.audit || (!args.diff && !args.out)) {
    let sources;
    try {
      sources = cluster.collectAuditSources(liveYaml);
    } catch (err) {
      console.error(`\x1b[31mError parsing cluster response:\x1b[0m ${err.message}`);
      process.exitCode = 1;
      return;
    }

    if (args.clusterScoped && !args.namespace) {
      try {
        const scoped = cluster.fetchClusterScopedManifests(args);
        if (scoped.yaml) {
          const scopedSources = cluster.collectAuditSources(scoped.yaml);
          sources.records.push(...scopedSources.records);
          sources.coverage.resources += scopedSources.coverage.resources;
          sources.coverage.original += scopedSources.coverage.original;
          sources.coverage.liveOnly += scopedSources.coverage.liveOnly;
          sources.coverage.invalidOriginal += scopedSources.coverage.invalidOriginal;
        }
        if (scoped.skipped.length > 0 && !args.quiet && !['json', 'sarif'].includes((args.format || '').toLowerCase())) {
          console.error(`\x1b[90mNote:\x1b[0m Skipped unavailable/unauthorized cluster-scoped kinds: ${scoped.skipped.join(', ')}`);
        }
      } catch (err) {
        if (!args.quiet) {
          console.error(`\x1b[33mWarning:\x1b[0m Could not read cluster-scoped resources: ${err.message}`);
        }
      }
    }

    if (args.helmReleases) {
      try {
        const secretsYaml = cluster.fetchHelmReleaseSecrets(args);
        const helmSources = cluster.collectHelmReleaseSources(secretsYaml);
        sources.records.push(...helmSources.records);
        sources.coverage.resources += helmSources.records.length;
        sources.coverage.original += helmSources.records.length;
        sources.coverage.invalidOriginal += helmSources.invalidReleases;
      } catch (err) {
        if (!args.quiet) {
          console.error(`\x1b[33mWarning:\x1b[0m Could not read Helm release secrets: ${err.message}`);
        }
      }
    }

    const auditResults = sources.records.map(({ resource, source }) =>
      audit.auditContent(JSON.stringify(resource), `Live Cluster (${source})`, args));
    const report = {
      filesScanned: 1,
      documentsScanned: auditResults.reduce((total, result) => total + result.documentsScanned, 0),
      deprecatedCount: auditResults.reduce((total, result) => total + result.items.length, 0),
      items: auditResults.flatMap((result) => result.items),
      coverage: sources.coverage,
    };
    const output = audit.formatReport(report, args.format);
    if (args.outputFile) {
      fs.writeFileSync(args.outputFile, output, 'utf8');
      if (!args.quiet) console.error(`Audit report written to: ${args.outputFile}`);
    } else {
      console.log(output);
    }

    if (args.annotations && !['json', 'sarif'].includes((args.format || '').toLowerCase())) {
      const annotations = audit.formatGitHubAnnotations(report);
      if (annotations) console.log(annotations);
    }

    if (process.env.GITHUB_STEP_SUMMARY && (args.format === 'markdown' || args.format === 'md')) {
      try {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, output + '\n');
      } catch {}
    }

    if (args.check && (audit.shouldFailAudit(report, args) ||
        (args.requireOriginal && sources.coverage.original !== sources.coverage.resources))) {
      process.exitCode = 1;
    }
    return;
  }

  const docs = yaml.parseDocuments(liveYaml).flatMap((doc) => {
    const resource = yaml.toPlainObject(doc);
    return resource && resource.kind === 'List' && Array.isArray(resource.items)
      ? resource.items
      : [doc];
  });
  const events = [];
  const reporter = (e) => events.push(e);
  const migratedDocs = migration.parseDocs(docs, {
    reporter,
    targetVersion: args.targetVersion,
    annotate: args.annotate || args.stamp,
    annotateInline: args.annotateInline || args['annotate-inline'],
    includeEcosystem: args.includeEcosystem,
    customRules: args.customRules,
  });
  const changed = hasMigrationChanges(events);
  const needsWork = changed || needsManualMigration(events);
  const newContent = changed ? yaml.dumpDocuments(migratedDocs) : liveYaml;
  reportManualMigrations(events);

  if (args.diff) {
    const diff = createUnifiedDiff(liveYaml, newContent, 'Live Cluster');
    if (diff) console.log(diff);
    if (args.check && needsWork) {
      process.exitCode = 1;
    }
    return;
  }

  if (args.check) {
    if (needsWork) process.exitCode = 1;
    return;
  }

  if (args.out && !args.dryRun) {
    fs.writeFileSync(args.out, newContent, 'utf8');
    if (!args.quiet) console.error(`Migrated cluster manifests saved to: ${args.out}`);
  } else {
    process.stdout.write(newContent);
  }
}

function promptSync(question) {
  process.stdout.write(question);
  let fd;
  try {
    fd = fs.openSync('/dev/tty', 'r');
  } catch {
    return 'y';
  }
  const buf = Buffer.alloc(1024);
  let bytesRead = 0;
  try {
    bytesRead = fs.readSync(fd, buf, 0, 1024, null);
  } catch {
    return 'y';
  } finally {
    try { fs.closeSync(fd); } catch {}
  }
  return buf.toString('utf8', 0, bytesRead).trim().toLowerCase();
}

function askConfirmation(filePath, diffFn, options = {}) {
  if (typeof options.prompter === 'function') {
    return options.prompter(filePath, diffFn);
  }
  if (!process.stdin.isTTY) {
    return 'y';
  }
  return promptSync(`Apply changes to ${path.relative(process.cwd(), filePath) || filePath}? [y/n/d/a/q] (default: y): `);
}

function main(argv, overrides = {}) {
  let args;
  try {
    args = Object.assign(cli.parseArgs(argv), overrides);
  } catch (e) {
    console.error(`\x1b[31mError:\x1b[0m ${e.message}`);
    console.log(cli.getHelpText());
    process.exitCode = 1;
    return;
  }

  if (args.help) {
    console.log(cli.getHelpText());
    return;
  }

  if (args.version) {
    console.log(`janos v${cli.getVersion()}`);
    return;
  }

  // Load .janos.yaml / .janos.yml if present or explicitly specified via --config
  try {
    const startDir = args.dir || (args.file ? path.dirname(args.file) : process.cwd());
    const loadedConfig = config.loadConfig(startDir, args.config);
    if (loadedConfig.includeEcosystem && !args.includeEcosystem) {
      args.includeEcosystem = true;
    }
    if (loadedConfig.targetVersion && !args.targetVersion) {
      args.targetVersion = loadedConfig.targetVersion;
    }
    if (loadedConfig.failOn && !args.failOn) {
      args.failOn = loadedConfig.failOn;
    }
    if (loadedConfig.ignore) {
      args.ignore = args.ignore ? `${loadedConfig.ignore},${args.ignore}` : loadedConfig.ignore;
    }
    if (loadedConfig.rules && loadedConfig.rules.length > 0) {
      args.customRules = [...(args.customRules || []), ...loadedConfig.rules];
    }
  } catch (e) {
    console.error(`\x1b[31mError loading config:\x1b[0m ${e.message}`);
    process.exitCode = 1;
    return;
  }

  if (args.validateOffline) {
    try {
      schemaVersion(args.targetVersion);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
      return;
    }
  }

  if ((args.validate || args.validateOffline) && (args.audit || args.stdin || args.chart || args.kustomize || args.cluster || args.ingressToGateway)) {
    console.error('Validation is supported only for plain YAML migration with -f or -d.');
    process.exitCode = 1;
    return;
  }

  // 1. STDIN Mode
  if (args.stdin) {
    handleStdin(args);
    return;
  }

  // 2. Helm Chart Mode
  if (args.chart) {
    handleHelmChart(args);
    return;
  }

  // 2b. Kustomize Mode
  if (args.kustomize) {
    handleKustomize(args);
    return;
  }

  // 3. Live Cluster Mode
  if (args.cluster || args.live) {
    handleCluster(args);
    return;
  }

  if (!args.file && !args.dir) {
    console.error('\x1b[31mError:\x1b[0m argument -d, -f, --chart, --kustomize, --cluster, or STDIN must be provided.');
    console.log(cli.getHelpText());
    process.exitCode = 1;
    return;
  }

  let filesToProcess = [];
  if (args.file) {
    if (!fs.existsSync(args.file)) {
      console.error(`\x1b[31mError:\x1b[0m File not found: ${args.file}`);
      process.exitCode = 1;
      return;
    }
    filesToProcess = [args.file];
  } else if (args.dir) {
    if (!fs.existsSync(args.dir)) {
      console.error(`\x1b[31mError:\x1b[0m Directory not found: ${args.dir}`);
      process.exitCode = 1;
      return;
    }
    try {
      filesToProcess = findYamlFiles(args.dir, { ignore: args.ignore });
    } catch (err) {
      console.error(`Cannot scan directory: ${err.message}`);
      process.exitCode = 1;
      return;
    }
  }

  if (filesToProcess.length === 0) {
    if (!args.quiet) {
      console.log('No YAML files found to process.');
    }
    return;
  }

  if (args.ingressToGateway && args.out && filesToProcess.length > 1) {
    console.error('\x1b[31mError:\x1b[0m --out requires a single input file in Gateway mode.');
    process.exitCode = 1;
    return;
  }

  // Pluto-style Audit mode
  if (args.audit) {
    let report;
    try {
      report = audit.auditFiles(filesToProcess, args);
    } catch (err) {
      console.error(`\x1b[31mError auditing files:\x1b[0m ${err.message}`);
      process.exitCode = 1;
      return;
    }
    const output = audit.formatReport(report, args.format);
    if (args.outputFile) {
      fs.writeFileSync(args.outputFile, output, 'utf8');
      if (!args.quiet) console.log(`Audit report written to: ${args.outputFile}`);
    } else {
      console.log(output);
    }

    if (args.annotations && !['json', 'sarif'].includes((args.format || '').toLowerCase())) {
      const annotations = audit.formatGitHubAnnotations(report);
      if (annotations) console.log(annotations);
    }

    if (process.env.GITHUB_STEP_SUMMARY && (args.format === 'markdown' || args.format === 'md')) {
      try {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, output + '\n');
      } catch {}
    }

    if (report.errors?.length || (args.check && audit.shouldFailAudit(report, args))) {
      process.exitCode = 1;
    }
    return;
  }

  if (!args.quiet) {
    let mode = 'Converting';
    if (args.check) mode = 'Checking';
    else if (args.dryRun) mode = 'Dry-run previewing';
    else if (args.ingressToGateway) mode = 'Migrating Ingress to Gateway API for';

    const versionNote = args.targetVersion ? ` (target version: v${args.targetVersion})` : '';
    console.log(`${mode} ${filesToProcess.length} YAML file(s)${versionNote}...`);
  }

  let changedCount = 0;
  let manualCount = 0;
  let validatedFiles = 0;
  let serverValidated = 0;
  let failedFiles = 0;
  const warnings = [];
  let applyAll = false;
  let aborted = false;

  for (const file of filesToProcess) {
    if (aborted) break;
    const res = convertFile(file, args);
    if (res.events.some(event => event.mode === 'offline')) validatedFiles++;
    if (res.events.some(event => event.mode === 'server')) serverValidated++;

    if (res.error) {
      failedFiles++;
      console.error(`\x1b[31m✖ Could not process file:\x1b[0m ${file}`);
      console.error(`  ${res.error.message}`);
      process.exitCode = 1;
      continue;
    }

    if (res.events) {
      for (const ev of res.events) {
        if (ev.type === 'warning' || ev.type === 'manual') {
          warnings.push({ file, message: ev.message, type: ev.type });
        }
        if (ev.type === 'manual') manualCount++;
      }
    }

    if (res.changed) {
      if (args.interactive && !args.dryRun && !args.check) {
        let shouldWrite = applyAll;
        if (!applyAll) {
          let answered = false;
          while (!answered) {
            const destination = res.outPath || file;
            const rel = path.relative(process.cwd(), destination) || destination;
            const before = res.outPath && fs.existsSync(destination)
              ? fs.readFileSync(destination, 'utf8')
              : res.outPath ? '' : res.originalContent;
            const promptDiff = () => createUnifiedDiff(before, res.newContent, rel);
            const rawAns = askConfirmation(destination, promptDiff, args);
            const ans = (rawAns || 'y').trim().toLowerCase();
            if (ans === 'y' || ans === 'yes' || ans === '') {
              shouldWrite = true;
              answered = true;
            } else if (ans === 'n' || ans === 'no') {
              shouldWrite = false;
              answered = true;
              if (!args.quiet) console.log(`  \x1b[90m• Skipped: ${file}\x1b[0m`);
            } else if (ans === 'd' || ans === 'diff') {
              const diffStr = promptDiff();
              if (diffStr) console.log('\n' + diffStr + '\n');
              else console.log('\n(No visual diff)\n');
            } else if (ans === 'a' || ans === 'all') {
              applyAll = true;
              shouldWrite = true;
              answered = true;
            } else if (ans === 'q' || ans === 'quit') {
              if (!args.quiet) console.log('\n\x1b[33mMigration aborted by user.\x1b[0m');
              aborted = true;
              break;
            } else {
              console.log('Please choose: [y]es, [n]o, [d]iff, [a]ll, or [q]uit.');
            }
          }
        }
        if (aborted) break;

        if (shouldWrite) {
          fs.writeFileSync(res.outPath || file, res.newContent, 'utf8');
          changedCount++;
          if (!args.quiet) {
            console.log(`\x1b[33m•\x1b[0m Converted: ${file}`);
            for (const ev of res.events) {
              if (ev.message && ev.type !== 'warning') {
                console.log(`    ↳ ${ev.message}`);
              }
            }
          }
        }
      } else {
        changedCount++;
        if (!args.quiet) {
          const actionLabel = args.check || args.dryRun ? 'Needs migration' : 'Converted';
          console.log(`\x1b[33m•\x1b[0m ${actionLabel}: ${file}`);
          for (const ev of res.events) {
            if (ev.message && ev.type !== 'warning') {
              console.log(`    ↳ ${ev.message}`);
            }
          }
        }
      }
    }
  }

  if (warnings.length > 0 && !args.quiet) {
    const hasManual = warnings.some((warning) => warning.type === 'manual');
    console.log(hasManual ? '\n\x1b[33mManual migration required / warnings:\x1b[0m' :
      '\n\x1b[33mWarnings:\x1b[0m');
    const seen = new Set();
    for (const w of warnings) {
      const key = `${w.file}:${w.message}`;
      if (!seen.has(key)) {
        seen.add(key);
        console.log(`  \x1b[33m⚠\x1b[0m [${path.basename(w.file)}] ${w.message}`);
      }
    }
  }

  if (!args.quiet) {
    console.log('\nSummary:');
    console.log(`  Files scanned:  ${filesToProcess.length}`);
    console.log(`  Files with changes: ${changedCount}`);
    console.log(`  Manual resources:   ${manualCount}`);
    if (args.validateOffline) console.log(`  Offline schema checks passed: ${validatedFiles} file(s)`);
    if (args.validate) console.log(`  Server dry-runs passed: ${serverValidated} file(s)`);
    if (failedFiles) console.log(`  Files with errors: ${failedFiles}`);
  }

  if (args.gitBlameIgnore && changedCount > 0 && !args.dryRun && !args.check) {
    handleGitBlameIgnore(args.dir || (args.file ? path.dirname(args.file) : '.'), args.quiet);
  }

  if (args.check && (changedCount > 0 || manualCount > 0)) {
    process.exitCode = 1;
  }
}

function findGitRoot(startDir) {
  let current = path.resolve(startDir || '.');
  while (current && current !== path.dirname(current)) {
    if (fs.existsSync(path.join(current, '.git'))) {
      return current;
    }
    current = path.dirname(current);
  }
  return null;
}

function handleGitBlameIgnore(targetDir, quiet = false) {
  const repoRoot = findGitRoot(targetDir) || path.resolve(targetDir || '.');
  const blameFile = path.join(repoRoot, '.git-blame-ignore-revs');
  const today = new Date().toISOString().split('T')[0];

  const header = `# .git-blame-ignore-revs\n# Commits in this file are ignored by git blame to preserve original author history.\n# Configure locally via: git config blame.ignoreRevsFile .git-blame-ignore-revs\n\n`;

  const exists = fs.existsSync(blameFile);
  let content = exists ? fs.readFileSync(blameFile, 'utf8') : header;

  const entry = `# Janos automated migration (${today})\n# Add your commit SHA below after committing:\n# <COMMIT_HASH>\n`;
  if (!content.includes(`Janos automated migration (${today})`)) {
    content += (content.endsWith('\n') ? '' : '\n') + entry;
    fs.writeFileSync(blameFile, content, 'utf8');
  }

  try {
    const { execSync } = require('child_process');
    execSync('git config blame.ignoreRevsFile .git-blame-ignore-revs', {
      cwd: repoRoot,
      stdio: 'ignore',
    });
  } catch {}

  if (!quiet) {
    console.log(`\n\x1b[32m✔\x1b[0m Configured Git blame ignore file at: ${blameFile}`);
    console.log(`  \x1b[90mTip: Once you commit this migration, add the commit SHA to .git-blame-ignore-revs to keep blame clean.\x1b[0m`);
  }

  return blameFile;
}

if (require.main === module) {
  main();
}

module.exports = {
  main,
  convertFile,
  findYamlFiles,
  createUnifiedDiff,
  handleStdin,
  handleHelmChart,
  handleKustomize,
  handleCluster,
  askConfirmation,
  handleGitBlameIgnore,
  findGitRoot,
};
