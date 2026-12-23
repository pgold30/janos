/**
 * Copyright 2026, Pablo Loschi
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

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { normalizeKind, resolveMigrationRule, parseVersionNum, LATEST_K8S_VERSION } = require('./migration');

/**
 * Checks if a directory is a Helm chart (contains Chart.yaml or Chart.yml).
 *
 * @param {string} dirPath
 * @returns {boolean}
 */
function isHelmChart(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return false;
  try {
    return (
      fs.existsSync(path.join(dirPath, 'Chart.yaml')) ||
      fs.existsSync(path.join(dirPath, 'Chart.yml'))
    );
  } catch {
    return false;
  }
}

/**
 * Checks whether the helm binary is available in PATH.
 *
 * @returns {boolean}
 */
function isHelmInstalled() {
  try {
    execFileSync('helm', ['version', '--short'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Renders a Helm chart into a multi-document YAML stream using 'helm template'.
 *
 * @param {string} chartPath
 * @param {Object} [options]
 * @returns {string} Rendered YAML stream
 */
function renderChart(chartPath, options = {}) {
  const releaseName = options.releaseName || 'janos-release';
  const args = ['template', releaseName, chartPath];

  if (options.values) {
    args.push('-f', options.values);
  }
  if (options.kubeVersion) {
    args.push('--kube-version', options.kubeVersion);
  }

  try {
    return execFileSync('helm', args, { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
  } catch (err) {
    const errorMsg = err.stderr ? err.stderr.toString() : err.message;
    throw new Error(`Failed to render Helm chart at "${chartPath}": ${errorMsg}`);
  }
}

/**
 * Checks whether file content contains Helm / Go template interpolations (e.g. {{ ... }}).
 *
 * @param {string} content
 * @returns {boolean}
 */
function isHelmTemplate(content) {
  if (typeof content !== 'string') return false;
  return /\{\{[-]?\s*.*?\s*[-]?\}\}/s.test(content);
}

/**
 * Audits unrendered Helm templates by scanning for apiVersion and kind declarations.
 *
 * @param {string} content
 * @param {string} [filePath]
 * @returns {Array<Object>} Deprecated items found
 */
function auditHelmTemplate(content, filePath = 'template.yaml', options = {}) {
  const lines = content.split(/\r?\n/);
  const items = [];

  let currentKind = null;
  let currentName = 'unnamed';
  let currentApi = null;
  let currentLine = null;
  let inMetadata = false;

  const needsStructure = new Set([
    'ResourceClaim', 'ResourceClaimTemplate', 'ResourceSlice',
    'PodDisruptionBudget', 'EndpointSlice', 'Event', 'PriorityLevelConfiguration',
    'PodSecurityPolicy', 'HorizontalPodAutoscaler', 'Ingress',
    'CustomResourceDefinition', 'ValidatingWebhookConfiguration',
    'MutatingWebhookConfiguration', 'CertificateSigningRequest',
    'Deployment', 'DaemonSet', 'StatefulSet', 'ReplicaSet',
  ]);

  function flushResource() {
    const resolved = currentKind && currentApi ? resolveMigrationRule(currentKind, currentApi, options) : null;
    if (resolved) {
      const { rule, removedIn } = resolved;
      const remVer = parseVersionNum(removedIn);
      const targetVer = options.targetVersion
        ? parseVersionNum(options.targetVersion)
        : parseVersionNum(LATEST_K8S_VERSION);
      const status = remVer <= targetVer ? 'REMOVED' : 'DEPRECATED';

      const deferred = options.targetVersion && status === 'DEPRECATED';
      const manual = !deferred && needsStructure.has(currentKind);
      const item = {
        action: deferred ? 'DEFER' : manual ? 'MANUAL' : 'MIGRATE',
        ...(manual && { reason: `${currentKind} in an unrendered Helm template needs structural review. Render the chart and migrate the rendered manifest.` }),
        kind: currentKind,
        name: currentName,
        namespace: 'default',
        currentApi,
        targetApi: rule.target,
        removedIn: `v${removedIn}`,
        status,
        file: filePath,
        warning: rule.warning || null,
        isHelmTemplate: true,
      };
      if (currentLine !== null) {
        item.line = currentLine;
      }
      items.push(item);
    }
    currentKind = null;
    currentName = 'unnamed';
    currentApi = null;
    currentLine = null;
    inMetadata = false;
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (/^---(?:\s+#.*)?\s*$/.test(line)) {
      flushResource();
      continue;
    }

    const apiMatch = line.match(/^apiVersion:\s*["']?([A-Za-z0-9_./-]+)["']?\s*(?:#.*)?$/);
    if (apiMatch) {
      currentApi = apiMatch[1].trim();
      currentLine = i + 1;
    }

    const kindMatch = line.match(/^kind:\s*["']?([A-Za-z0-9_-]+)["']?\s*(?:#.*)?$/);
    if (kindMatch) {
      currentKind = normalizeKind(kindMatch[1]);
    }

    if (/^[A-Za-z]/.test(line)) inMetadata = /^metadata:\s*(?:#.*)?$/.test(line);
    const nameMatch = inMetadata && line.match(/^\s+name:\s*["']?([^\s"'{}]+)["']?/);
    if (nameMatch) {
      currentName = nameMatch[1];
    }
  }

  flushResource();
  return items;
}

/**
 * Line-based migrator for unrendered Helm templates containing Go syntax.
 * Replaces deprecated apiVersion lines while preserving all Go templating blocks byte-for-byte.
 *
 * @param {string} content
 * @param {Object} [options]
 * @returns {{ content: string, changed: boolean, events: Array }}
 */
function migrateHelmTemplate(content, options = {}) {
  const lines = content.split(/\r?\n/);
  const events = [];
  let changed = false;
  for (const item of auditHelmTemplate(content, 'template.yaml', options)) {
    if (item.action === 'DEFER') continue;
    if (item.action === 'MANUAL') {
      events.push({ type: 'manual', message: item.reason });
      continue;
    }
    const i = item.line - 1;
    lines[i] = lines[i].replace(item.currentApi, () => item.targetApi);
    if (options.annotateInline || options['annotate-inline']) {
      lines[i] += ` # [janos]: migrated from ${item.currentApi}`;
    }
    changed = true;
    events.push({
      type: 'migrated',
      message: `Replace apiVersion for "${item.kind}" in Helm template: ${item.currentApi} -> ${item.targetApi}`,
    });
  }

  return {
    content: lines.join(content.includes('\r\n') ? '\r\n' : '\n'),
    changed,
    events,
  };
}

module.exports = {
  isHelmChart,
  isHelmInstalled,
  renderChart,
  isHelmTemplate,
  auditHelmTemplate,
  migrateHelmTemplate,
};
