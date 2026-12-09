// GitHub の Git Data API とプルリクエストの API をサーバーの中継（/api/github）越しに呼ぶ
import { REPO } from './config.js';

const OWNER = REPO.split('/')[0];

// GitHub の拒否を原因ごとに分ける。kind: 'rule'（ruleset 違反）| 'permission'（App の権限不足）| 'refused'（マージの拒否）| 'http'
const describe = (status, data, refused) => {
  const raw = String(data?.message ?? data?.error ?? `HTTP ${status}`).replace(/\s+/g, ' ').trim();
  if (/Repository rule violations/i.test(raw)) return ['rule', `リポジトリのルール（ruleset）に拒否されました: ${raw}`];
  if (/Resource not accessible by integration/i.test(raw)) return ['permission', `GitHub App にこの操作の権限がありません。App の Repository permissions（Contents、Checks、Pull requests）を確認してください: ${raw}`];
  if (refused) return ['refused', `${refused}: ${raw}`];
  return ['http', raw];
};

class GitHubError extends Error {
  constructor(status, data, refused) {
    const [kind, message] = describe(status, data, refused);
    super(message);
    this.status = status;
    this.kind = kind;
  }
}

const MERGE_REFUSED = {
  405: 'GitHub がプルリクエストのマージを拒否しました',
  409: '検査したコミットの後に下書きブランチが更新されたため、マージを止めました',
};

const toBase64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromBase64 = (b64) => Uint8Array.from(atob(b64.replace(/\n/g, '')), (c) => c.charCodeAt(0));

// request(method, path, body) は { status, data } を返す。path はリポジトリからの相対
export function createRepo(request) {
  const call = async (method, path, body) => {
    const { status, data } = await request(method, path, body);
    if (status >= 400) throw new GitHubError(status, data);
    return data;
  };
  // 「早送りでない」「既に存在する」「存在しない」の 422 だけを、他で更新された印（衝突）として false を返す。ルール違反や権限不足は投げる
  const refWrite = async (method, path, body) => {
    const { status, data } = await request(method, path, body);
    if (status === 422 && /not a fast forward|already exists|does not exist/i.test(data?.message ?? '')) return false;
    if (status >= 400) throw new GitHubError(status, data);
    return true;
  };
  return {
    async getRef(branch) {
      const { status, data } = await request('GET', `/git/ref/heads/${branch}`);
      if (status === 404) return null;
      if (status >= 400) throw new GitHubError(status, data);
      return data.object.sha;
    },
    async draftBranches() {
      const data = await call('GET', '/git/matching-refs/heads/draft/');
      return data.map((r) => ({ slug: r.ref.replace('refs/heads/draft/', ''), sha: r.object.sha }));
    },
    getCommit: async (sha) => {
      const c = await call('GET', `/git/commits/${sha}`);
      return { sha: c.sha, tree: c.tree.sha, parents: c.parents.map((p) => p.sha) };
    },
    async listFiles(treeSha) {
      const t = await call('GET', `/git/trees/${treeSha}?recursive=1`);
      if (t.truncated) throw new Error('ツリーが大きすぎて一覧できません');
      return t.tree.filter((e) => e.type === 'blob').map(({ path, mode, sha }) => ({ path, mode, sha }));
    },
    getBlob: async (sha) => fromBase64((await call('GET', `/git/blobs/${sha}`)).content),
    createBlob: async (content) => (await call('POST', '/git/blobs', typeof content === 'string' ? { content, encoding: 'utf-8' } : { content: toBase64(content), encoding: 'base64' })).sha,
    createTree: async (baseTree, files) => (await call('POST', '/git/trees', { base_tree: baseTree, tree: files.map(({ path, mode = '100644', sha }) => ({ path, mode, type: 'blob', sha })) })).sha,
    createCommit: async (message, tree, parents) => (await call('POST', '/git/commits', { message, tree, parents })).sha,
    createRef: (branch, sha) => refWrite('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha }),
    updateRef: (branch, sha, force) => refWrite('PATCH', `/git/refs/heads/${branch}`, { sha, force }),
    deleteRef: (branch) => call('DELETE', `/git/refs/heads/${branch}`),
    mergeBase: async (a, b) => (await call('GET', `/compare/${a}...${b}`)).merge_base_commit.sha,
    async findPull(head, base) {
      const pulls = await call('GET', `/pulls?${new URLSearchParams({ head: `${OWNER}:${head}`, base })}`);
      return pulls[0]?.number ?? null;
    },
    createPull: async (head, base, title) => (await call('POST', '/pulls', { head, base, title })).number,
    // sha が head の先端のときだけマージさせ、main にできたコミットを返す
    async mergePull(number, sha, title) {
      const { status, data } = await request('PUT', `/pulls/${number}/merge`, { sha, merge_method: 'squash', commit_title: title, commit_message: '' });
      if (status >= 400) throw new GitHubError(status, data, MERGE_REFUSED[status]);
      return data.sha;
    },
    checkRuns: async (sha, name) => (await call('GET', `/commits/${sha}/check-runs?check_name=${encodeURIComponent(name)}`)).check_runs.map(({ status, conclusion, html_url }) => ({ status, conclusion, url: html_url })),
  };
}

// ブラウザから中継を呼ぶ request。トークンの期限切れでは一度だけセッションを更新してやり直す
let refreshing = null;
export const refreshSession = () => (refreshing ??= fetch('/api/auth/session', { credentials: 'same-origin' }).then((r) => r.ok).finally(() => { refreshing = null; }));

export async function browserRequest(method, path, body) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch('/api/github', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'x-editor': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ method, path: `/repos/${REPO}${path}`, body }),
    });
    const data = await res.json().catch(() => null);
    if (res.ok) return data;
    if (res.status === 401 && data?.error === 'token_expired' && attempt === 0 && (await refreshSession())) continue;
    return { status: res.status, data };
  }
}
