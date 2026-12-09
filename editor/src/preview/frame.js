// プレビュー用 iframe。親から受け取った <article> を本番と同じ外枠の中に差し込む
const swap = (html) => { document.querySelector('article').outerHTML = html; };

window.addEventListener('message', (e) => {
  if (e.origin === location.origin && e.data?.type === 'article') swap(e.data.html);
});

if (new URLSearchParams(location.search).has('harness')) {
  // 一致検査（test/parity）用。エディタと同じ Worker で描画する
  const { createRenderer } = await import('../render/client.js');
  const renderer = createRenderer();
  window.__render = async (slug, source, images) => {
    const r = await renderer.render(slug, source, images);
    if (r.ok) swap(r.html);
    return r;
  };
}
parent.postMessage({ type: 'preview-ready' }, location.origin);
