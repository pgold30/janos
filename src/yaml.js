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
const { isDeepStrictEqual } = require('node:util');
const YAML = require('yaml');

// Parser messages can include manifest excerpts. Only expose the code and position in reports.
function parseDiagnostic(error) {
  if (!(error instanceof YAML.YAMLParseError)) return null;
  const line = error.linePos?.[0]?.line;
  return { message: `Invalid YAML (${error.code})`, ...(line && { line }) };
}

function parseDocuments(content) {
  if (typeof content !== 'string') {
    return [];
  }
  const docs = YAML.parseAllDocuments(content, { keepSourceTokens: true });
  for (const doc of docs) {
    if (doc.errors.length > 0) throw doc.errors[0];
  }
  return docs;
}

// Share the original nodes so edits retain the List wrapper, order and comments.
function* resources(doc) {
  const node = YAML.isDocument(doc) ? doc.contents : doc;
  if (YAML.isMap(node) && node.get('kind') === 'List' && YAML.isSeq(node.get('items'))) {
    for (const item of node.get('items').items) {
      if (!YAML.isMap(item)) throw new Error('Expected a resource mapping in List.items');
      const child = new YAML.Document();
      child.contents = item;
      yield* resources(child);
    }
  } else if (node?.kind === 'List' && Array.isArray(node.items)) {
    for (const item of node.items) yield* resources(item);
  } else {
    yield doc;
  }
}

// Match the dominant sequence indentation of the original document. New
// sequences have no source tokens and should not influence the choice.
function indentSequences(doc) {
  let balance = 0;
  YAML.visit(doc, {
    Pair(_, pair) {
      const key = pair.key?.srcToken;
      const value = pair.value?.srcToken;
      if (key && value?.type === 'block-seq') {
        balance += value.indent === key.indent ? -1 : 1;
      }
    },
  });
  return balance >= 0;
}

function dumpDocuments(docs) {
  if (!docs || docs.length === 0) return '';
  return docs
    .map((doc, idx) => {
      if (!doc) return '';
      let str;
      if (YAML.isDocument(doc)) {
        str = doc.toString({ indentSeq: indentSequences(doc) });
      } else {
        str = YAML.stringify(doc);
      }
      if (idx > 0 && !str.startsWith('---')) {
        return '---\n' + str;
      }
      return str;
    })
    .join('');
}

// A full serialization can reindent hundreds of unrelated container lines.
// Patch simple workload scalars and an inferred selector at their original
// offsets, then require a complete semantic match with the migration plan.
function dumpMigration(docs, source, options = {}) {
  const doc = docs[0];
  if (docs.length !== 1 || doc.get('apiVersion') !== 'apps/v1' ||
      options.annotateInline || options['annotate-inline'] || options.annotate || options.stamp) {
    return dumpDocuments(docs);
  }
  const original = parseDocuments(source)[0];
  const api = original.get('apiVersion', true);
  const spec = original.get('spec');
  if (!api?.range || !YAML.isMap(spec) || !spec.range || !spec.srcToken || spec.flow) return dumpDocuments(docs);
  const edits = [];
  if (api.value !== 'apps/v1') edits.push([api.range[0], api.range[1], 'apps/v1']);
  const selectors = original.getIn(['spec', 'template', 'spec', 'nodeSelector']);
  if (YAML.isMap(selectors)) {
    for (const { key } of selectors.items) {
      if (key?.range && ['beta.kubernetes.io/os', 'beta.kubernetes.io/arch'].includes(key.value)) {
        edits.push([key.range[0], key.range[1], key.value.slice(5)]);
      }
    }
  }
  if (!spec.has('selector') && doc.hasIn(['spec', 'selector'])) {
    const start = spec.range[0] - spec.srcToken.indent;
    const indent = ' '.repeat(spec.srcToken.indent);
    const selector = doc.toJS().spec.selector;
    const newline = source.includes('\r\n') ? '\r\n' : '\n';
    const block = YAML.stringify({ selector }).trimEnd().split('\n').map(line => indent + line).join(newline);
    edits.push([start, start, block + newline]);
  }
  let candidate = source;
  for (const [start, end, value] of edits.sort((a, b) => b[0] - a[0])) {
    candidate = candidate.slice(0, start) + value + candidate.slice(end);
  }
  try {
    const parsed = parseDocuments(candidate);
    if (parsed.length === 1 && isDeepStrictEqual(parsed[0].toJS(), doc.toJS())) return candidate;
  } catch {
    // Flow styles, aliases and duplicate keys may require full serialization.
  }
  return dumpDocuments(docs);
}

function readFile(path) {
  const fileContent = fs.readFileSync(path, 'utf8');
  return parseDocuments(fileContent);
}

function writeFile(path, docsOrString) {
  const content = typeof docsOrString === 'string' ? docsOrString : dumpDocuments(docsOrString);
  fs.writeFileSync(path, content, 'utf8');
}

function toPlainObject(doc) {
  if (!doc) return doc;
  if (typeof doc.toJS === 'function') {
    return doc.toJS();
  }
  return doc;
}

module.exports = {
  parseDocuments,
  parseDiagnostic,
  resources,
  dumpDocuments,
  dumpMigration,
  readFile,
  writeFile,
  toPlainObject,
};
