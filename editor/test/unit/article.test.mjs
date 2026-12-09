import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createBodyState, bodyText } from '../../src/body-state.js';
import { blogSchema } from '../../../src/schema.ts';
import { parseArticle, serialize, setBody, currentValues } from '../../src/article.js';
import { fieldsOf, toInput, applyInput, newArticleText } from '../../src/schema-form.js';

const dirs = ['../../../src/blog', '../fixtures/roundtrip', '../parity/fixtures'].map((d) => new URL(`${d}/`, import.meta.url));
const corpus = dirs.flatMap((d) => readdirSync(d).filter((f) => /\.mdx?$/.test(f)).map((f) => [f, readFileSync(new URL(f, d), 'utf8')]));
const fields = fieldsOf(blogSchema);
const bytes = (s) => Buffer.from(s, 'utf8');
const assertSameBytes = (actual, expected) => assert.ok(bytes(actual).equals(bytes(expected)), `bytes differ:\n${JSON.stringify(actual)}\n${JSON.stringify(expected)}`);
// エディタの本文欄を通したときの文字列
const throughEditor = (body) => bodyText(createBodyState(body));

test('コーパスに CRLF、末尾改行なし、コメント、ブロック配列が含まれる', () => {
  const all = corpus.map(([, raw]) => raw).join('');
  assert.ok(corpus.length >= 8);
  for (const needle of ['\r\n', '# ', '\n  - ']) assert.ok(all.includes(needle), needle);
  assert.ok(corpus.some(([, raw]) => !raw.endsWith('\n')));
});

test('スキーマからフォーム項目を作る', () => {
  assert.deepEqual(fields.map((f) => `${f.key}:${f.kind}${f.optional ? '?' : ''}`), ['title:string', 'description:string', 'pubDate:date', 'updatedDate:date?', 'author:string?', 'image:object?', 'tags:strings?', 'draft:boolean?']);
  assert.deepEqual(fields.find((f) => f.key === 'image').fields.map((f) => f.key), ['url', 'alt']);
});

for (const [name, raw] of corpus) {
  test(`${name}: 開いてそのまま書き戻すとバイト単位で同一`, () => assertSameBytes(serialize(parseArticle(raw)), raw));

  test(`${name}: フォームの全項目を表示どおりに入れ直しても同一`, () => {
    let a = parseArticle(raw);
    const values = currentValues(a);
    for (const f of fields) {
      if (f.kind === 'object') for (const c of f.fields) a = applyInput(a, fields, [f.key, c.key], toInput(c, values[f.key]?.[c.key]));
      else a = applyInput(a, fields, [f.key], toInput(f, values[f.key]));
    }
    assert.equal(a.edits.length, 0);
    assertSameBytes(serialize(a), raw);
  });

  test(`${name}: 本文をエディタ欄に通しても同一`, () => {
    const a = parseArticle(raw);
    assertSameBytes(serialize(setBody(a, throughEditor(a.body))), raw);
  });

  test(`${name}: タイトルだけ変えると変わるのはその1行だけ`, () => {
    const edited = serialize(applyInput(parseArticle(raw), fields, ['title'], '新しいタイトル'));
    const before = raw.split('\n'), after = edited.split('\n');
    assert.equal(before.length, after.length);
    const changed = before.filter((l, i) => l !== after[i]);
    assert.equal(changed.length, 1);
    assert.match(changed[0], /^title:/);
    assert.equal(currentValues(parseArticle(edited)).title, '新しいタイトル');
  });

  test(`${name}: draft を切り替えて戻すと同一`, () => {
    const a = parseArticle(raw);
    const shown = toInput(fields.find((f) => f.key === 'draft'), currentValues(a).draft);
    const back = applyInput(applyInput(a, fields, ['draft'], !shown), fields, ['draft'], shown);
    assertSameBytes(serialize(back), raw);
  });

  test(`${name}: 項目の追加・置換・削除が読み戻せて、改行コードも揃う`, () => {
    let a = parseArticle(raw);
    a = applyInput(a, fields, ['image', 'url'], '/images/x/og.png');
    a = applyInput(a, fields, ['image', 'alt'], '代替');
    a = applyInput(a, fields, ['updatedDate'], '2026-12-09');
    a = applyInput(a, fields, ['tags'], 'a, b c, q"uote');
    const out = serialize(a);
    const v = currentValues(parseArticle(out));
    assert.deepEqual(v.image, { url: '/images/x/og.png', alt: '代替' });
    assert.deepEqual(v.tags, ['a', 'b c', 'q"uote']);
    assert.equal(String(v.updatedDate), '2026-12-09');
    if (raw.startsWith('---\r\n')) assert.ok(!/[^\r]\n/.test(out.slice(0, out.indexOf('\r\n---', 4))), 'CRLF の frontmatter に LF だけの行が混じった');

    let b = parseArticle(out);
    b = applyInput(b, fields, ['image', 'url'], '');
    b = applyInput(b, fields, ['image', 'alt'], '');
    b = applyInput(b, fields, ['updatedDate'], '');
    const removed = serialize(b);
    assert.equal(currentValues(parseArticle(removed)).image, undefined);
    assert.ok(!removed.includes('url:'));
    assert.ok(!/\n\r?\n---/.test(removed.slice(0, removed.indexOf('---', 4) + 3)), '閉じフェンスの前に空行が残った');
  });
}

test('日時の pubDate は同じ日付を選び直しても時刻を消さない', () => {
  const raw = '---\ntitle: "t"\ndescription: "d"\npubDate: 2026-01-21T09:00:00+09:00\n---\n';
  const a = applyInput(parseArticle(raw), fields, ['pubDate'], '2026-01-21');
  assertSameBytes(serialize(a), raw);
  assert.match(serialize(applyInput(a, fields, ['pubDate'], '2026-02-01')), /^pubDate: 2026-02-01$/m);
});

test('CRLF と LF が混在した本文もエディタ欄を通して同一', () => {
  const body = 'a\r\nb\nc\r\n';
  assert.equal(throughEditor(body), body);
});

test('新規記事の初期テキストはスキーマの検証を通る', () => {
  const text = newArticleText(fields, '2026-12-09');
  assert.equal(text, '---\ntitle: ""\ndescription: ""\npubDate: 2026-12-09\n---\n\n');
  const parsed = blogSchema.safeParse(currentValues(parseArticle(text)));
  assert.ok(parsed.success);
});
