import { useEffect, useState } from 'preact/hooks';
import { PHASE_LABEL } from '../publish.js';
import { SITE_URL } from '../config.js';

export async function fetchDeployStatus(params = {}) {
  const res = await fetch(`/api/deploy-status?${new URLSearchParams(params)}`, { credentials: 'same-origin' });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  return data;
}

const STATE_JA = { ready: '公開済み', building: 'ビルド中', enqueued: '待機中', new: '待機中', uploading: 'アップロード中', uploaded: 'アップロード済み', preparing: '準備中', prepared: '準備済み', processing: '処理中', error: '失敗', rejected: '却下', skipped: 'スキップ' };
const time = (s) => (s ? new Date(s).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

// phase: { kind, sha?, message?, url?, deployState?, slug? }
export function DeployPanel({ phase }) {
  const [deploys, setDeploys] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    const load = () => fetchDeployStatus().then((d) => live && (setDeploys(d.deploys), setError('')), (e) => live && setError(e.message));
    load();
    const t = setInterval(load, 15000);
    return () => { live = false; clearInterval(t); };
  }, [phase?.kind]);
  const label = phase && PHASE_LABEL[phase.kind];
  return (
    <section class="deploy-panel" aria-label="公開状況">
      <h2>公開状況</h2>
      {label ? (
        <div class={`phase phase-${phase.kind}`}>
          <span class="badge">{label}</span>
          <span class="phase-detail">
            {phase.kind === 'committing' && (phase.action === 'delete' ? '削除用のコミットを作っています' : '公開用のコミットを作っています')}
            {phase.kind === 'ci' && 'GitHub Actions のビルド検査を待っています'}
            {phase.kind === 'merging' && 'プルリクエストを main にマージしています'}
            {phase.kind === 'deploying' && `Netlify でビルドしています（${STATE_JA[phase.deployState] ?? phase.deployState}）`}
            {phase.kind === 'verifying' && (phase.action === 'delete' ? '記事ページが 404 を返すのを待っています' : '記事ページの配信を確認しています')}
            {phase.kind === 'published' && <a href={`${SITE_URL}/blog/${phase.slug}/`} target="_blank" rel="noreferrer">{`${SITE_URL}/blog/${phase.slug}/`}</a>}
            {phase.kind === 'deleted' && <>{`${SITE_URL}/blog/${phase.slug}/`} は 404 を返しています。{phase.kept?.length > 0 && ` 他の記事が使っている画像は残しました: ${phase.kept.join(', ')}`} <a href="#/">一覧へ戻る</a></>}
            {phase.kind === 'failed' && <>{phase.message}{phase.url && <> <a href={phase.url} target="_blank" rel="noreferrer">詳細</a></>}</>}
          </span>
          {phase.sha && <code>{phase.sha.slice(0, 7)}</code>}
        </div>
      ) : <p class="muted">この記事の公開処理はまだありません。</p>}
      <h3>Netlify の最近のデプロイ</h3>
      {error && <p class="error">{error}</p>}
      {deploys && (
        <ul class="deploys">
          {deploys.map((d) => (
            <li key={d.id}>
              <span class={`badge state-${d.state}`}>{STATE_JA[d.state] ?? d.state}</span>
              <code>{d.commit_ref?.slice(0, 7) ?? '-'}</code>
              <span class="deploy-title">{d.title ?? d.branch}</span>
              <time>{time(d.published_at ?? d.created_at)}</time>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
