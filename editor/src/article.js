// 記事ファイルの読み書き。変更したキーの値だけを元テキスト上で差し替え、未変更の部分は1バイトも変えない
import { parseDocument, isMap, isScalar } from 'yaml';

const FENCE = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/;

// base: 開いたときのテキスト。edits: base の frontmatter に対する変更。body: 本文
export function parseArticle(raw) {
  const m = FENCE.exec(raw);
  if (!m) return { raw, fmText: null, doc: null, body: raw, edits: [] };
  const fmText = m[1];
  const doc = parseDocument(fmText, { keepSourceTokens: true });
  if (doc.errors.length) throw new Error(doc.errors.map((e) => e.message).join('\n'));
  if (!isMap(doc.contents)) throw new Error('frontmatter がマップではありません');
  return { raw, fmText, fmStart: raw.indexOf(fmText), head: m[0], doc, body: raw.slice(m[0].length), edits: [], eol: m[0].includes('\r\n') ? '\r\n' : '\n' };
}

export const baseValues = (article) => (article.doc ? article.doc.toJS() : {});

export function currentValues(article) {
  const values = baseValues(article);
  for (const { key, value } of article.edits) {
    if (value === undefined) delete values[key];
    else values[key] = value;
  }
  return values;
}

const isDate = (v) => v instanceof Date;
const canonical = (v) => {
  if (isDate(v)) return v.toISOString().endsWith('T00:00:00.000Z') ? v.toISOString().slice(0, 10) : v.toISOString();
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v;
};
export const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

// base と同じ値を入れ直すのは変更ではない
export function setField(article, key, value) {
  const edits = article.edits.filter((e) => e.key !== key);
  if (!same(baseValues(article)[key], value)) edits.push({ key, value });
  return { ...article, edits };
}

export const setBody = (article, body) => ({ ...article, body });

const scalar = (v) => (isDate(v) ? canonical(v) : JSON.stringify(v));
const render = (value, eol) => {
  if (Array.isArray(value)) return `[${value.map(scalar).join(', ')}]`;
  if (value && typeof value === 'object' && !isDate(value)) return Object.entries(value).map(([k, v]) => `${eol}  ${k}: ${render(v, eol)}`).join('');
  return scalar(value);
};
const isBlock = (v) => v && typeof v === 'object' && !Array.isArray(v) && !isDate(v);

export function serialize(article) {
  if (!article.doc) return article.body;
  const { eol } = article;
  let fm = article.fmText;
  const map = article.doc.contents;
  const spliced = [];
  for (const { key, value } of article.edits) {
    const pair = map.items.find((p) => isScalar(p.key) && p.key.value === key);
    if (pair) {
      const block = isBlock(value) || isMap(pair.value);
      const start = block ? pair.key.range[1] : pair.value.range[0];
      let end = pair.value.range[1];
      while (end > start && (fm[end - 1] === '\n' || fm[end - 1] === '\r')) end--;
      const text = value === undefined ? null : block ? `:${render(value, eol).replace(/^(?!\r?\n)/, ' ')}` : render(value, eol);
      spliced.push({ start, end, text, pair });
    } else if (value !== undefined) {
      fm += `${eol}${key}: ${render(value, eol)}`;
    }
  }
  for (const s of spliced.sort((a, b) => b.start - a.start)) {
    if (s.text === null) {
      const lineStart = fm.lastIndexOf('\n', s.pair.key.range[0]) + 1;
      const lineEnd = fm.indexOf('\n', s.end);
      fm = lineEnd === -1 ? fm.slice(0, lineStart).replace(/\r?\n$/, '') : fm.slice(0, lineStart) + fm.slice(lineEnd + 1);
    } else {
      fm = fm.slice(0, s.start) + s.text + fm.slice(s.end);
    }
  }
  return article.raw.slice(0, article.fmStart) + fm + article.head.slice(article.fmStart + article.fmText.length) + article.body;
}
