import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { parseArticle, serialize, setBody, currentValues } from '../article.js';
import { applyInput, newArticleText } from '../schema-form.js';
import { openArticle, saveDraft, isDirty, articlePath, assetDir, ogpDir, draftBranch } from '../drafts.js';
import { publish, deleteArticle, waitForDeploy } from '../publish.js';
import { autosavesFor, putAutosave, deleteAutosave, deleteAutosavesFor } from '../autosave.js';
import { prepareImage, safeName, toPreviewImage } from '../images.js';
import { SourceEditor, insertBlock } from './SourceEditor.jsx';
import { FrontmatterForm } from './FrontmatterForm.jsx';
import { LinkCardDialog, DeleteDialog } from './Dialogs.jsx';
import { DeployPanel, fetchDeployStatus } from './DeployPanel.jsx';

const today = () => new Date().toISOString().slice(0, 10);
const phaseKey = (slug) => `publish:${slug}`;
const savedPhase = (slug) => JSON.parse(localStorage.getItem(phaseKey(slug)) ?? 'null');

function Preview({ result }) {
  const frame = useRef();
  const ready = useRef(false);
  const html = result?.ok ? result.html : null;
  const post = () => { if (html && ready.current) frame.current.contentWindow.postMessage({ type: 'article', html }, location.origin); };
  useEffect(() => {
    const onMessage = (e) => { if (e.source === frame.current?.contentWindow && e.data?.type === 'preview-ready') { ready.current = true; post(); } };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  });
  useEffect(post, [html]);
  return (
    <div class="preview-pane">
      <iframe ref={frame} src="/preview.html" title="プレビュー" />
      {result && !result.ok && <pre class="preview-error" role="alert">{result.error}</pre>}
    </div>
  );
}

export function Editor({ repo, slug, renderer, fields }) {
  const [base, setBase] = useState(null);
  const [article, setArticle] = useState(null);
  const [pending, setPending] = useState([]);
  const [docKey, setDocKey] = useState(0);
  const [loadKey, setLoadKey] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [status, setStatus] = useState(null);
  const [restore, setRestore] = useState(null);
  const [preview, setPreview] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [tab, setTab] = useState('source');
  const [statusOpen, setStatusOpen] = useState(() => Boolean(savedPhase(slug)));
  const [phase, setPhaseState] = useState(() => savedPhase(slug));
  const [busy, setBusy] = useState(false);
  const viewRef = useRef();
  const ogpInput = useRef();
  const imageInput = useRef();
  const committedImages = useRef(new Map());
  const path = articlePath(slug);

  const text = useMemo(() => (article ? serialize(article) : null), [article]);
  const dirty = base ? isDirty(base, text, pending) : false;
  const values = useMemo(() => (article ? currentValues(article) : {}), [article]);

  const setPhase = (p) => {
    setPhaseState(p);
    if (p) localStorage.setItem(phaseKey(slug), JSON.stringify(p));
    else localStorage.removeItem(phaseKey(slug));
  };

  useEffect(() => {
    let live = true;
    setLoadError('');
    (async () => {
      const b = await openArticle(repo, slug);
      const initial = b.baseText ?? newArticleText(fields, today());
      const offer = (await autosavesFor(path)).find((s) => s.text !== initial || s.images.length);
      if (!live) return;
      setBase(b);
      setArticle(parseArticle(initial));
      setPending([]);
      setRestore(offer ? { ...offer, sameBase: offer.baseCommit === b.baseCommit } : null);
      setDocKey((k) => k + 1);
    })().catch((e) => live && setLoadError(e.message));
    return () => { live = false; };
  }, [slug, loadKey]);

  // 自動保存は IndexedDB にだけ書く。変更がなくなったら消す
  const flushAutosave = () => {
    if (!base || restore) return;
    if (isDirty(base, text, pending)) return putAutosave(path, base.baseCommit, { text, images: pending.map(({ path: p, bytes, width, height }) => ({ path: p, bytes, width, height })) });
    return deleteAutosave(path, base.baseCommit);
  };
  useEffect(() => {
    const t = setTimeout(flushAutosave, 800);
    return () => clearTimeout(t);
  }, [text, pending, base, restore]);

  const imageMap = () => Object.fromEntries([...committedImages.current, ...pending.map((p) => [p.path, p])]);
  async function render(source) {
    let r = await renderer.render(slug, source, imageMap());
    const loadable = (r.missing ?? []).filter((p) => base.files[p]);
    if (loadable.length) {
      await Promise.all(loadable.map(async (p) => committedImages.current.set(p, await toPreviewImage(await repo.getBlob(base.files[p]), p))));
      r = await renderer.render(slug, source, imageMap());
    }
    return r;
  }
  useEffect(() => {
    if (text == null) return;
    let live = true;
    const t = setTimeout(() => render(text).then((r) => live && setPreview(r)), 120);
    return () => { live = false; clearTimeout(t); };
  }, [text, pending]);

  // 公開の途中で再読み込みしたときは、デプロイの確認だけ続ける
  useEffect(() => {
    const p = savedPhase(slug);
    // 削除し終えた記事を開き直したとき（同じ slug で作り直すときを含む）は、前の削除の表示を残さない
    if (p?.kind === 'deleted') setPhase(null);
    else if (p && ['deploying', 'verifying'].includes(p.kind)) watchDeploy(p.sha, p.title, p.action);
    else if (p && ['committing', 'ci', 'merging'].includes(p.kind)) setPhase({ ...p, kind: 'failed', message: `前回の${p.action === 'delete' ? '削除' : '公開'}処理はページを閉じたため中断されました。もう一度押してください` });
  }, [slug]);

  async function save() {
    if (!dirty) {
      setStatus({ kind: 'nochange', message: '変更はありません' });
      return base;
    }
    setBusy(true);
    try {
      setStatus({ kind: 'saving', message: '検証しています' });
      const checked = await render(text);
      if (!checked.ok) {
        setStatus({ kind: 'invalid', message: `保存できません。\n${checked.error}` });
        return null;
      }
      setStatus({ kind: 'saving', message: '保存しています' });
      const r = await saveDraft(repo, base, text, pending, values.title);
      if (r.kind === 'conflict') {
        await flushAutosave();
        setStatus({ kind: 'conflict', message: '下書きが別の場所で更新されています。上書きはしていません。' });
        return null;
      }
      for (const p of pending) committedImages.current.set(p.path, p);
      await deleteAutosave(path, base.baseCommit);
      setBase(r.base);
      setArticle(parseArticle(text));
      setPending([]);
      setStatus({ kind: 'saved', message: `下書きを保存しました（${r.base.baseCommit.slice(0, 7)}）` });
      return r.base;
    } catch (e) {
      setStatus({ kind: 'error', message: e.message });
      return null;
    } finally {
      setBusy(false);
    }
  }

  // action が 'delete' なら、記事ページが 404 を返すまで待つ
  async function watchDeploy(sha, title, action) {
    const kept = savedPhase(slug)?.kept;
    try {
      await waitForDeploy(fetchDeployStatus, { sha, slug, title, gone: action === 'delete', onPhase: (p) => setPhase({ ...p, slug, title, action, kept }) });
    } catch (e) {
      setPhase({ kind: 'failed', slug, sha, action, message: e.message });
    }
  }

  async function publishArticle() {
    if (values.draft === true) return setStatus({ kind: 'invalid', message: 'draft: true のままでは本番に表示されません。記事情報の draft を外してから公開してください' });
    const saved = await save();
    if (!saved) return;
    if (!saved.branchExists) return setStatus({ kind: 'nochange', message: '公開済みの内容から変更がありません' });
    setTab('status');
    setStatusOpen(true);
    setBusy(true);
    try {
      const r = await publish(repo, { slug, title: values.title, onPhase: (p) => setPhase({ ...p, slug }) });
      if (r.kind === 'nochange') {
        setPhase(null);
        return setStatus({ kind: 'nochange', message: '公開版と同じ内容です' });
      }
      // 下書きブランチは消えたので、公開したコミットを新しい基準にする
      setBase({ ...saved, baseCommit: r.sha, branchExists: false });
      setPhase({ kind: 'deploying', slug, sha: r.sha, title: values.title });
      setStatus(null);
      await watchDeploy(r.sha, values.title);
    } catch (e) {
      setPhase({ kind: 'failed', slug, message: e.message, url: e.url });
    } finally {
      setBusy(false);
    }
  }

  // 下書きブランチだけ消す。公開済みの記事なら未公開の変更を捨てるだけで、記事は残る
  async function discardDraft() {
    setDialog(null);
    await repo.deleteRef(draftBranch(slug));
    await deleteAutosavesFor(path);
    location.hash = '#/';
  }

  // main から記事を消す。公開と同じくプルリクエストをマージし、デプロイ後に記事ページが 404 を返したら削除済み
  async function removeArticle() {
    setDialog(null);
    setTab('status');
    setStatusOpen(true);
    setBusy(true);
    const action = 'delete';
    try {
      const r = await deleteArticle(repo, { slug, title: values.title, onPhase: (p) => setPhase({ ...p, slug, action }) });
      await deleteAutosavesFor(path);
      if (r.kind === 'nochange') return setPhase({ kind: 'failed', slug, action, message: 'main にこの記事はありません' });
      setPhase({ kind: 'deploying', slug, sha: r.sha, action, kept: r.kept });
      await watchDeploy(r.sha, values.title, action);
    } catch (e) {
      setPhase({ kind: 'failed', slug, action, message: e.message, url: e.url });
    } finally {
      setBusy(false);
    }
  }

  const taken = (p) => p in base.files || pending.some((x) => x.path === p);
  async function addImage(file, dir) {
    const img = await prepareImage(file);
    const name = safeName(file.name, img.ext, (n) => taken(dir + n));
    const { url } = await toPreviewImage(img.bytes, name);
    const entry = { path: dir + name, bytes: img.bytes, width: img.width, height: img.height, url };
    setPending((list) => [...list, entry]);
    return { name, alt: file.name.replace(/\.[^.]+$/, '') };
  }
  async function insertImages(files) {
    for (const file of files) {
      const { name, alt } = await addImage(file, assetDir(slug));
      insertBlock(viewRef.current, `![${alt.replace(/[[\]]/g, '')}](../assets/${slug}/${name})`);
    }
  }
  async function pickOgp(file) {
    const { name } = await addImage(file, ogpDir(slug));
    setArticle((a) => {
      let next = applyInput(a, fields, ['image', 'url'], `/images/${slug}/${name}`);
      if (!currentValues(next).image?.alt) next = applyInput(next, fields, ['image', 'alt'], currentValues(next).title ?? '');
      return next;
    });
  }

  function applyRestore() {
    if (!restore.sameBase) deleteAutosave(path, restore.baseCommit);
    setArticle(parseArticle(restore.text));
    setPending(restore.images.map((i) => ({ ...i, url: URL.createObjectURL(new Blob([i.bytes])) })));
    setRestore(null);
    setDocKey((k) => k + 1);
  }
  function dismissRestore() {
    deleteAutosave(path, restore.baseCommit);
    setRestore(null);
  }

  if (loadError) return <main class="center"><p class="error">{loadError}</p><a href="#/">一覧へ戻る</a></main>;
  if (!article) return <main class="center"><p>読み込み中…</p></main>;
  const isNew = base.baseText === null;
  // 削除を始めたら、この画面からは保存も公開もさせない
  const deleting = phase?.action === 'delete' && phase.kind !== 'failed';
  return (
    <div class="editor" data-tab={tab} data-status={statusOpen ? 'open' : 'closed'}>
      <header class="toolbar">
        <a href="#/" class="back">← 一覧</a>
        <span class="doc-title"><strong>{values.title || '（無題）'}</strong> <code>{slug}</code></span>
        <span class={`dirty ${dirty ? 'on' : ''}`}>{isNew ? '未保存の新規記事' : dirty ? '未保存の変更あり' : base.branchExists ? '下書き保存済み' : '公開版と同じ'}</span>
        <span class="spacer" />
        <button type="button" onClick={() => imageInput.current.click()}>画像</button>
        <button type="button" onClick={() => setDialog('linkcard')}>リンクカード</button>
        <button type="button" class="status-toggle" aria-pressed={statusOpen} onClick={() => setStatusOpen((o) => !o)}>公開状況</button>
        {base.branchExists && <button type="button" class="danger" onClick={() => setDialog('delete-draft')} disabled={busy || deleting}>下書きを削除</button>}
        {base.onMain && <button type="button" class="danger" onClick={() => setDialog('delete-article')} disabled={busy || deleting}>記事を削除</button>}
        <button type="button" onClick={save} disabled={busy || deleting}>下書き保存</button>
        <button type="button" class="primary" onClick={publishArticle} disabled={busy || deleting}>公開</button>
        <input ref={imageInput} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={(e) => { insertImages([...e.currentTarget.files]); e.currentTarget.value = ''; }} />
        <input ref={ogpInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { pickOgp(e.currentTarget.files[0]); e.currentTarget.value = ''; }} />
      </header>
      {restore && (
        <div class="banner" role="alert">
          {restore.sameBase ? '前回の未保存の変更が残っています' : '別の版を元にした未保存の変更が残っています（復元すると今の版の上に置き換わります）'}
          （{new Date(restore.savedAt).toLocaleString('ja-JP')}）
          <button type="button" class="primary" onClick={applyRestore}>復元する</button>
          <button type="button" onClick={dismissRestore}>破棄する</button>
        </div>
      )}
      {status && (
        <div class={`status status-${status.kind}`} role="status">
          <span>{status.message}</span>
          {status.kind === 'conflict' && <button type="button" onClick={() => { setStatus(null); setLoadKey((k) => k + 1); }}>最新の版を読み込む</button>}
        </div>
      )}
      <nav class="tabs">
        {[['source', '編集'], ['preview', 'プレビュー'], ['status', '公開状況']].map(([k, label]) => <button type="button" key={k} class={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{label}</button>)}
      </nav>
      <div class="workspace">
        <div class="edit-pane">
          <FrontmatterForm fields={fields} values={values} onInput={(p, v) => setArticle((a) => applyInput(a, fields, p, v))} onPickImage={() => ogpInput.current.click()} />
          <SourceEditor docKey={docKey} body={article.body} viewRef={viewRef} onChange={(body) => setArticle((a) => setBody(a, body))} onFiles={insertImages} />
        </div>
        <Preview result={preview} />
        <DeployPanel phase={phase} />
      </div>
      {dialog === 'delete-draft' && <DeleteDialog slug={slug} mode="draft" onMain={base.onMain} onDelete={discardDraft} onClose={() => setDialog(null)} />}
      {dialog === 'delete-article' && <DeleteDialog slug={slug} mode="article" hasDraft={base.branchExists} onDelete={removeArticle} onClose={() => setDialog(null)} />}
      {dialog === 'linkcard' && <LinkCardDialog onClose={() => setDialog(null)} onInsert={(tag) => { setDialog(null); insertBlock(viewRef.current, tag); }} />}
    </div>
  );
}
