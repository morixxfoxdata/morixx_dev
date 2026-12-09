import { toInput } from '../schema-form.js';

// zod スキーマから作った項目をそのまま並べる。項目の一覧はここに書かない
function Field({ field, value, path, onInput, onPickImage }) {
  const id = `fm-${path.join('-')}`;
  const label = <label for={id}>{path.join('.')}{field.optional ? '' : ' *'}</label>;
  const shown = toInput(field, value);
  const hint = field.fallback !== undefined && field.kind !== 'boolean' ? `既定: ${[].concat(field.fallback).join(', ') || '（なし）'}` : '';
  switch (field.kind) {
    case 'boolean':
      return <div class="field field-check"><input id={id} type="checkbox" checked={shown} onChange={(e) => onInput(path, e.currentTarget.checked)} />{label}</div>;
    case 'date':
      return <div class="field">{label}<input id={id} type="date" value={shown} onChange={(e) => onInput(path, e.currentTarget.value)} /></div>;
    case 'strings':
      return <div class="field">{label}<input id={id} type="text" value={shown} placeholder={`カンマ区切り。${hint}`} onInput={(e) => onInput(path, e.currentTarget.value)} /></div>;
    default:
      return (
        <div class="field">
          {label}
          <div class="field-row">
            <input id={id} type="text" value={shown} placeholder={hint} onInput={(e) => onInput(path, e.currentTarget.value)} />
            {path.join('.') === 'image.url' && <button type="button" onClick={onPickImage}>画像を選ぶ</button>}
          </div>
        </div>
      );
  }
}

// スマートフォン幅では本文を先に見せるため、最初は畳んでおく
const openInitially = !matchMedia('(max-width: 767px)').matches;

export function FrontmatterForm({ fields, values, onInput, onPickImage }) {
  return (
    <details class="frontmatter" open={openInitially}>
      <summary>記事情報（frontmatter）</summary>
      <div class="fields">
        {fields.map((f) => (f.kind === 'object'
          ? <fieldset key={f.key}><legend>{f.key}{f.optional ? '（任意）' : ''}</legend>{f.fields.map((c) => <Field key={c.key} field={c} value={values[f.key]?.[c.key]} path={[f.key, c.key]} onInput={onInput} onPickImage={onPickImage} />)}</fieldset>
          : <Field key={f.key} field={f} value={values[f.key]} path={[f.key]} onInput={onInput} onPickImage={onPickImage} />))}
      </div>
    </details>
  );
}
