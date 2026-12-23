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
  readFile,
  writeFile,
  toPlainObject,
};
