import { useState } from 'preact/hooks';
import { SLUG_PATTERN } from '../config.js';

function Dialog({ title, children, onClose, onSubmit, submitLabel, busy }) {
  return (
    <div class="dialog-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <form class="dialog" role="dialog" aria-label={title} onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
        <h2>{title}</h2>
        {children}
        <div class="dialog-actions">
          <button type="button" onClick={onClose}>キャンセル</button>
          <button type="submit" class="primary" disabled={busy}>{submitLabel}</button>
        </div>
      </form>
    </div>
  );
}

// MDX の属性値。二重引用符を含むときは式にする
const attr = (name, value) => (value.includes('"') ? `${name}={${JSON.stringify(value)}}` : `${name}="${value}"`);
export const linkCardTag = (url, title) => `<LinkCard ${attr('url', url)} ${attr('title', title)} />`;

export function LinkCardDialog({ onInsert, onClose }) {
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const submit = () => {
    if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) return setError('http(s) の URL を入力してください');
    if (!title.trim()) return setError('タイトルを入力してください');
    onInsert(linkCardTag(url, title.trim()));
  };
  return (
    <Dialog title="リンクカードを挿入" onClose={onClose} onSubmit={submit} submitLabel="挿入">
      <label>URL<input name="url" type="url" value={url} autoFocus placeholder="https://example.com/" onInput={(e) => setUrl(e.currentTarget.value.trim())} /></label>
      <label>タイトル<input name="title" type="text" value={title} onInput={(e) => setTitle(e.currentTarget.value)} /></label>
      {error && <p class="error">{error}</p>}
    </Dialog>
  );
}

export function NewArticleDialog({ isTaken, onCreate, onClose }) {
  const [slug, setSlug] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!SLUG_PATTERN.test(slug)) return setError('英小文字・数字・ハイフンだけで入力してください（例: my-first-post）');
    setBusy(true);
    try {
      if (await isTaken(slug)) return setError('この slug は公開済みの記事か下書きで使われています');
      onCreate(slug);
    } catch (e) {
      setError(String(e.message));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title="新しい記事" onClose={onClose} onSubmit={submit} submitLabel="作成" busy={busy}>
      <label>slug（URL の末尾）<input name="slug" type="text" value={slug} autoFocus placeholder="my-first-post" onInput={(e) => setSlug(e.currentTarget.value.trim())} /></label>
      <p class="hint">記事の URL は https://morixx.dev/blog/{slug || '<slug>'}/ になります。</p>
      {error && <p class="error">{error}</p>}
    </Dialog>
  );
}
