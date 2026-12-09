import { useState } from 'preact/hooks';
import { SLUG_PATTERN } from '../config.js';

function Dialog({ title, children, onClose, onSubmit, submitLabel, busy, submitClass = 'primary' }) {
  return (
    <div class="dialog-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <form class="dialog" role="dialog" aria-label={title} onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
        <h2>{title}</h2>
        {children}
        <div class="dialog-actions">
          <button type="button" onClick={onClose}>キャンセル</button>
          <button type="submit" class={submitClass} disabled={busy}>{submitLabel}</button>
        </div>
      </form>
    </div>
  );
}

// MDX の属性値。二重引用符を含むときは式にする
const attr = (name, value) => (value.includes('"') ? `${name}={${JSON.stringify(value)}}` : `${name}="${value}"`);
const linkCardTag = (url, title) => `<LinkCard ${attr('url', url)} ${attr('title', title)} />`;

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

// 削除の確認。slug をそのまま打ち込むまで削除できない。
// mode: 'article'（main から記事を消す）| 'draft'（下書きブランチだけ消す）
export function DeleteDialog({ slug, mode, onMain, hasDraft, onDelete, onClose }) {
  const [typed, setTyped] = useState('');
  const url = `https://morixx.dev/blog/${slug}/`;
  return (
    <Dialog title={mode === 'article' ? '記事を削除' : '下書きを削除'} onClose={onClose} onSubmit={() => typed === slug && onDelete()} submitLabel="削除する" submitClass="danger" busy={typed !== slug}>
      {mode === 'article' ? (
        <>
          <p>main から <code>src/blog/{slug}.mdx</code> と、他の記事が使っていない <code>src/assets/{slug}/</code> の画像を消すプルリクエストを作り、build 検査が通ったらマージします。<code>{url}</code> は 404 になり、一覧・RSS・サイトマップからも消えます。</p>
          {hasDraft && <p>未公開の下書き <code>draft/{slug}</code> も消えます。</p>}
          <p>Git の履歴には残りますが、エディタからは元に戻せません。</p>
        </>
      ) : onMain ? (
        <p>下書きブランチ <code>draft/{slug}</code> の未公開の変更と、このブラウザの自動保存を捨てます。公開中の記事はそのまま残ります。</p>
      ) : (
        <p>この記事は公開されていません。下書きブランチ <code>draft/{slug}</code> と、このブラウザの自動保存を削除します。元に戻せません。</p>
      )}
      <label>確認のため slug を入力<input name="confirm-slug" type="text" value={typed} autoFocus autocomplete="off" placeholder={slug} onInput={(e) => setTyped(e.currentTarget.value.trim())} /></label>
    </Dialog>
  );
}
