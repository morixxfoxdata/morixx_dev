// src/schema.ts の zod 定義をたどってフォームの項目を作り、入力欄の値と YAML の値を相互に変換する
import { baseValues, currentValues, same, setField } from './article.js';

function unwrap(type) {
  let optional = false;
  let fallback;
  for (;;) {
    const name = type._def.typeName;
    if (name === 'ZodOptional') { optional = true; type = type._def.innerType; }
    else if (name === 'ZodDefault') { optional = true; fallback = type._def.defaultValue(); type = type._def.innerType; }
    else return { type, optional, fallback };
  }
}

// [{ key, kind: 'string' | 'date' | 'boolean' | 'strings' | 'object', optional, fallback, fields? }]
export function fieldsOf(schema) {
  return Object.entries(schema.shape).map(([key, raw]) => {
    const { type, optional, fallback } = unwrap(raw);
    const name = type._def.typeName;
    const base = { key, optional, fallback };
    if (name === 'ZodString') return { ...base, kind: 'string' };
    if (name === 'ZodDate') return { ...base, kind: 'date' };
    if (name === 'ZodBoolean') return { ...base, kind: 'boolean' };
    if (name === 'ZodArray' && type._def.type._def.typeName === 'ZodString') return { ...base, kind: 'strings' };
    if (name === 'ZodObject') return { ...base, kind: 'object', fields: fieldsOf(type) };
    throw new Error(`フォームが対応していない型です: ${key} (${name})`);
  });
}

const dateText = (v) => (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);

// YAML の値 → 入力欄の値
export function toInput(field, value) {
  switch (field.kind) {
    case 'string': return value ?? '';
    case 'date': return value == null ? '' : dateText(value);
    case 'boolean': return Boolean(value ?? field.fallback);
    case 'strings': return (value ?? []).join(', ');
  }
}

// 入力欄の値 → YAML の値（undefined はキーを消す）
export function fromInput(field, input) {
  switch (field.kind) {
    case 'string': return input === '' && field.optional ? undefined : input;
    case 'date': return input ? new Date(`${input}T00:00:00Z`) : undefined;
    case 'boolean': return input;
    case 'strings': {
      const list = input.split(',').map((s) => s.trim()).filter(Boolean);
      return list.length === 0 && field.optional ? undefined : list;
    }
  }
}

// フォームの1欄の入力を記事に反映する。path は ['title'] や ['image', 'url']
export function applyInput(article, fields, path, input) {
  const [key, sub] = path;
  const field = fields.find((f) => f.key === key);
  const current = currentValues(article)[key];
  let value;
  if (field.kind === 'object') {
    const child = field.fields.find((f) => f.key === sub);
    if (input === toInput(child, current?.[sub])) return article;
    const next = Object.fromEntries(field.fields.map((f) => [f.key, f.key === sub ? fromInput(f, input) : current?.[f.key]]).filter(([, v]) => v !== undefined && v !== ''));
    value = Object.keys(next).length === 0 && field.optional ? undefined : next;
  } else {
    // 表示どおりの値を入れ直しただけなら変更しない（日時の時刻部分やタグの区切りを壊さない）
    if (input === toInput(field, current)) return article;
    value = fromInput(field, input);
  }
  // 元のファイルに無いキーを既定値に戻したときは、キーを書き足さない
  if (!(key in baseValues(article)) && field.fallback !== undefined && same(value, field.fallback)) value = undefined;
  return setField(article, key, value);
}

// 新規記事の初期テキスト。必須の項目だけを書く
export function newArticleText(fields, today) {
  const lines = fields.filter((f) => !f.optional).map((f) => `${f.key}: ${f.kind === 'date' ? today : f.kind === 'boolean' ? 'false' : f.kind === 'strings' ? '[]' : '""'}`);
  return `---\n${lines.join('\n')}\n---\n\n`;
}
