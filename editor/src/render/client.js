// MDX のコンパイルを Worker に投げる。結果は { ok, html, images, headings } または { ok: false, error, missing? }
export function createRenderer() {
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const pending = new Map();
  let nextId = 0;
  worker.onmessage = ({ data }) => {
    pending.get(data.id)?.(data);
    pending.delete(data.id);
  };
  return {
    render: (slug, source, images = {}) => new Promise((resolve) => {
      const id = ++nextId;
      pending.set(id, resolve);
      worker.postMessage({ id, slug, source, images });
    }),
  };
}
