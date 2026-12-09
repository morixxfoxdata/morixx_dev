// GitHub の Git Data API をメモリ上で再現する。createRepo に渡す request として使う
import { createHash } from 'node:crypto';

const hash = (value) => createHash('sha1').update(JSON.stringify(value)).digest('hex');

export class FakeGitHub {
  constructor(files = {}) {
    this.objects = new Map();
    this.refs = new Map();
    this.checks = new Map();
    this.onPush = () => {};
    this.onCheckPoll = () => {};
    const tree = this.put({ type: 'tree', files: Object.fromEntries(Object.entries(files).map(([p, text]) => [p, this.blob(Buffer.from(text))])) });
    this.refs.set('main', this.put({ type: 'commit', tree, parents: [], message: 'init' }));
  }

  put(obj) { const sha = hash(obj); this.objects.set(sha, obj); return sha; }
  blob(bytes) { return this.put({ type: 'blob', content: Buffer.from(bytes).toString('base64') }); }
  commitOf(branch) { return this.objects.get(this.refs.get(branch)); }
  filesOf(branch) {
    const tree = this.objects.get(this.commitOf(branch).tree).files;
    return Object.fromEntries(Object.entries(tree).map(([p, sha]) => [p, Buffer.from(this.objects.get(sha).content, 'base64').toString('utf8')]));
  }
  history(branch) {
    const out = [];
    for (let sha = this.refs.get(branch); sha; sha = this.objects.get(sha).parents[0]) out.push(sha);
    return out;
  }
  ancestors(sha) {
    const seen = new Set();
    const stack = [sha];
    while (stack.length) { const s = stack.pop(); if (!seen.has(s)) { seen.add(s); stack.push(...this.objects.get(s).parents); } }
    return seen;
  }
  // 別の書き手（別タブや手作業）によるコミット
  commitDirect(branch, files, message = 'other') {
    const parent = this.refs.get(branch);
    const base = this.objects.get(this.objects.get(parent).tree).files;
    const tree = this.put({ type: 'tree', files: { ...base, ...Object.fromEntries(Object.entries(files).map(([p, t]) => [p, this.blob(Buffer.from(t))])) } });
    const sha = this.put({ type: 'commit', tree, parents: [parent], message });
    this.refs.set(branch, sha);
    return sha;
  }

  request = async (method, path, body) => {
    const [route, query] = path.split('?');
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
      for (const e of body.tree) files[e.path] = e.sha;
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
    if (method === 'PATCH' && (m = route.match(/^\/git\/refs\/heads\/(.+)$/))) {
      const old = this.refs.get(m[1]);
      if (!old) return ok({ message: 'Reference does not exist' }, 422);
      if (!body.force && !this.ancestors(body.sha).has(old)) return ok({ message: 'Update is not a fast forward' }, 422);
      this.refs.set(m[1], body.sha);
      this.onPush(m[1], body.sha);
      return ok({});
    }
    if (method === 'DELETE' && (m = route.match(/^\/git\/refs\/heads\/(.+)$/))) { this.refs.delete(m[1]); return ok(null, 204); }
    if (method === 'GET' && (m = route.match(/^\/compare\/(.+)\.\.\.(.+)$/))) {
      const a = this.ancestors(this.refs.get(m[1]));
      const base = this.history(m[2]).find((s) => a.has(s)) ?? [...this.ancestors(this.refs.get(m[2]))].find((s) => a.has(s));
      return ok({ merge_base_commit: { sha: base } });
    }
    if (method === 'GET' && (m = route.match(/^\/commits\/(\w+)\/check-runs$/))) {
      this.onCheckPoll(m[1], query);
      return ok({ check_runs: this.checks.get(m[1]) ?? [] });
    }
    throw new Error(`fake: ${method} ${path}`);
  };
}
