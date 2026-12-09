// GitHub の Git Data API とプルリクエストをメモリ上で再現する。createRepo に渡す request として使う
import { createHash } from 'node:crypto';
import { REPO } from '../../src/config.js';

const hash = (value) => createHash('sha1').update(JSON.stringify(value)).digest('hex');
const OWNER = REPO.split('/')[0];
// リポジトリの ruleset（protect-main）と同じく、main は削除も直接の更新もできず、プルリクエストのマージでだけ動く
export const RULE_VIOLATION = 'Repository rule violations found\n\nChanges must be made through a pull request.\n\n';

export class FakeGitHub {
  constructor(files = {}) {
    this.objects = new Map();
    this.refs = new Map();
    this.checks = new Map();
    this.pulls = [];
    this.protectedRefs = new Set(['main']);
    this.requests = [];
    this.onPush = () => {};
    this.onCheckPoll = () => {};
    // { status, data } を返すと、その要求に GitHub がそのエラーを返したことにする
    this.intercept = () => null;
    const tree = this.put({ type: 'tree', files: Object.fromEntries(Object.entries(files).map(([p, text]) => [p, this.blob(Buffer.from(text))])) });
    this.refs.set('main', this.put({ type: 'commit', tree, parents: [], message: 'init' }));
  }

  put(obj) { const sha = hash(obj); this.objects.set(sha, obj); return sha; }
  blob(bytes) { return this.put({ type: 'blob', content: Buffer.from(bytes).toString('base64') }); }
  commitOf(branch) { return this.objects.get(this.refs.get(branch)); }
  treeFiles(commit) { return this.objects.get(this.objects.get(commit).tree).files; }
  filesOf(branch) {
    return Object.fromEntries(Object.entries(this.treeFiles(this.refs.get(branch))).map(([p, sha]) => [p, Buffer.from(this.objects.get(sha).content, 'base64').toString('utf8')]));
  }
  firstParents(sha) {
    const out = [];
    for (; sha; sha = this.objects.get(sha).parents[0]) out.push(sha);
    return out;
  }
  history(branch) { return this.firstParents(this.refs.get(branch)); }
  ancestors(sha) {
    const seen = new Set();
    const stack = [sha];
    while (stack.length) { const s = stack.pop(); if (!seen.has(s)) { seen.add(s); stack.push(...this.objects.get(s).parents); } }
    return seen;
  }
  mergeBase(a, b) {
    const seen = this.ancestors(a);
    return this.firstParents(b).find((s) => seen.has(s)) ?? [...this.ancestors(b)].find((s) => seen.has(s));
  }
  // 別の書き手（別タブや手作業、他のプルリクエストのマージ）によるコミット
  commitDirect(branch, files, message = 'other') {
    const parent = this.refs.get(branch);
    const tree = this.put({ type: 'tree', files: { ...this.treeFiles(parent), ...Object.fromEntries(Object.entries(files).map(([p, t]) => [p, this.blob(Buffer.from(t))])) } });
    const sha = this.put({ type: 'commit', tree, parents: [parent], message });
    this.refs.set(branch, sha);
    return sha;
  }

  pullView(pr) {
    return { number: pr.number, state: pr.state, title: pr.title, head: { ref: pr.head, sha: this.refs.get(pr.head) }, base: { ref: pr.base } };
  }

  // squash マージ。マージベースから head への変更を base の先端に重ね、親を base の先端にした1コミットを作る
  squash(pr, { sha, merge_method, commit_title }) {
    if (merge_method !== 'squash') throw new Error(`fake: merge_method ${merge_method}`);
    const head = this.refs.get(pr.head);
    const tip = this.refs.get(pr.base);
    if (sha !== head) return { status: 409, data: { message: 'Head branch was modified. Review and try the merge again.' } };
    const [ours, theirs, base] = [tip, head, this.mergeBase(tip, head)].map((c) => this.treeFiles(c));
    const files = { ...ours };
    for (const p of new Set([...Object.keys(theirs), ...Object.keys(base)])) {
      if (theirs[p] === base[p]) continue;
      if (ours[p] !== base[p] && ours[p] !== theirs[p]) return { status: 405, data: { message: 'Pull Request is not mergeable' } };
      if (theirs[p] === undefined) delete files[p];
      else files[p] = theirs[p];
    }
    // 実際の GitHub と同じく、検査したコミットとは別のコミットになる
    const merged = this.put({ type: 'commit', tree: this.put({ type: 'tree', files }), parents: [tip], message: commit_title, squashOf: pr.number });
    this.refs.set(pr.base, merged);
    Object.assign(pr, { state: 'closed', merged: true, mergedSha: merged });
    this.onPush(pr.base, merged);
    return { status: 200, data: { sha: merged, merged: true, message: 'Pull Request successfully merged' } };
  }

  request = async (method, path, body) => {
    const [route, query] = path.split('?');
    this.requests.push(`${method} ${route}`);
    const hit = this.intercept(method, route, body);
    if (hit) return hit;
    const ok = (data, status = 200) => ({ status, data });
    let m;
    if (method === 'GET' && (m = route.match(/^\/git\/ref\/heads\/(.+)$/))) return this.refs.has(m[1]) ? ok({ object: { sha: this.refs.get(m[1]) } }) : ok({ message: 'Not Found' }, 404);
    if (method === 'GET' && route === '/git/matching-refs/heads/draft/') return ok([...this.refs].filter(([r]) => r.startsWith('draft/')).map(([r, sha]) => ({ ref: `refs/heads/${r}`, object: { sha } })));
    if (method === 'GET' && (m = route.match(/^\/git\/commits\/(\w+)$/))) { const c = this.objects.get(m[1]); return ok({ sha: m[1], tree: { sha: c.tree }, parents: c.parents.map((sha) => ({ sha })) }); }
    if (method === 'GET' && (m = route.match(/^\/git\/trees\/(\w+)$/))) return ok({ truncated: false, tree: Object.entries(this.objects.get(m[1]).files).map(([p, sha]) => ({ path: p, mode: '100644', type: 'blob', sha })) });
    if (method === 'GET' && (m = route.match(/^\/git\/blobs\/(\w+)$/))) return ok({ content: this.objects.get(m[1]).content, encoding: 'base64' });
    if (method === 'POST' && route === '/git/blobs') return ok({ sha: this.blob(body.encoding === 'base64' ? Buffer.from(body.content, 'base64') : Buffer.from(body.content)) }, 201);
    if (method === 'POST' && route === '/git/trees') {
      const files = { ...this.objects.get(body.base_tree).files };
      for (const e of body.tree) {
        if (e.sha === null) delete files[e.path];
        else files[e.path] = e.sha;
      }
      return ok({ sha: this.put({ type: 'tree', files }) }, 201);
    }
    if (method === 'POST' && route === '/git/commits') return ok({ sha: this.put({ type: 'commit', tree: body.tree, parents: body.parents, message: body.message }) }, 201);
    if (method === 'POST' && route === '/git/refs') {
      const name = body.ref.replace('refs/heads/', '');
      if (this.refs.has(name)) return ok({ message: 'Reference already exists' }, 422);
      this.refs.set(name, body.sha);
      this.onPush(name, body.sha);
      return ok({}, 201);
    }
    if (['PATCH', 'DELETE'].includes(method) && (m = route.match(/^\/git\/refs\/heads\/(.+)$/)) && this.protectedRefs.has(m[1])) return ok({ message: RULE_VIOLATION, status: '422' }, 422);
    if (method === 'PATCH' && (m = route.match(/^\/git\/refs\/heads\/(.+)$/))) {
      const old = this.refs.get(m[1]);
      if (!old) return ok({ message: 'Reference does not exist' }, 422);
      if (!body.force && !this.ancestors(body.sha).has(old)) return ok({ message: 'Update is not a fast forward' }, 422);
      this.refs.set(m[1], body.sha);
      this.onPush(m[1], body.sha);
      return ok({});
    }
    if (method === 'DELETE' && (m = route.match(/^\/git\/refs\/heads\/(.+)$/))) { this.refs.delete(m[1]); return ok(null, 204); }
    if (method === 'GET' && (m = route.match(/^\/compare\/(.+)\.\.\.(.+)$/))) return ok({ merge_base_commit: { sha: this.mergeBase(this.refs.get(m[1]), this.refs.get(m[2])) } });
    if (method === 'GET' && (m = route.match(/^\/commits\/(\w+)\/check-runs$/))) {
      this.onCheckPoll(m[1], query);
      return ok({ check_runs: this.checks.get(m[1]) ?? [] });
    }
    if (method === 'GET' && route === '/pulls') {
      const q = new URLSearchParams(query);
      return ok(this.pulls.filter((p) => p.state === 'open' && `${OWNER}:${p.head}` === q.get('head') && p.base === q.get('base')).map((p) => this.pullView(p)));
    }
    if (method === 'POST' && route === '/pulls') {
      if (this.pulls.some((p) => p.state === 'open' && p.head === body.head && p.base === body.base)) return ok({ message: 'Validation Failed', errors: [{ message: `A pull request already exists for ${OWNER}:${body.head}.` }] }, 422);
      const pr = { number: this.pulls.length + 1, head: body.head, base: body.base, title: body.title, state: 'open' };
      this.pulls.push(pr);
      return ok(this.pullView(pr), 201);
    }
    if (method === 'PUT' && (m = route.match(/^\/pulls\/(\d+)\/merge$/))) {
      const pr = this.pulls[Number(m[1]) - 1];
      if (pr?.state !== 'open') return ok({ message: 'Pull Request is not mergeable' }, 405);
      return this.squash(pr, body);
    }
    throw new Error(`fake: ${method} ${path}`);
  };
}
