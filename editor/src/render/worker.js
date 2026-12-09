import './worker-env.js';
import { createProcessor, run, nodeTypes } from '@mdx-js/mdx';
import remarkGfm from 'remark-gfm';
import remarkSmartypants from 'remark-smartypants';
import rehypeRaw from 'rehype-raw';
import { rehypeShiki, rehypeHeadingIds, parseFrontmatter, remarkCollectImages } from '@astrojs/markdown-remark';
import { VFile } from 'vfile';
import { visit } from 'unist-util-visit';
import { blogSchema } from '../../../src/schema.ts';
import { jsx, jsxs, Fragment, render } from './runtime.js';
import { components } from './components.js';
import { article } from './chrome.js';

// @astrojs/mdx/dist/rehype-meta-string.js と同じ
const rehypeMetaString = () => (tree) => visit(tree, (n) => { if (n.type === 'element' && n.tagName === 'code' && n.data?.meta) { n.properties ??= {}; n.properties.metastring = n.data.meta; } });
// LinkCard は components で渡すので import 文は捨てる
const remarkDropComponentImports = () => (tree) => { tree.children = tree.children.filter((n) => !(n.type === 'mdxjsEsm' && /from\s+['"][^'"]*\/components\/[^'"]+\.astro['"]/.test(n.value))); };

const resolve = (from, rel) => {
  const parts = from.split('/').slice(0, -1);
  for (const p of rel.split('/')) {
    if (p === '..') parts.pop();
    else if (p !== '.') parts.push(p);
  }
  return parts.join('/').replace(/^\//, '');
};

// @astrojs/mdx の rehype-images-to-component 相当。ローカル画像を <Image> と同じ出力の AstroImage に置き換える
const rehypeLocalImages = () => (tree, file) => {
  const local = new Set(file.data.astro.localImagePaths ?? []);
  const { images, used } = file.data.preview;
  visit(tree, 'element', (node, index, parent) => {
    if (node.tagName !== 'img' || !node.properties.src) return;
    const src = decodeURI(String(node.properties.src));
    if (!local.has(src)) return;
    const path = resolve(file.path, src);
    used.add(path);
    const img = images[path];
    if (!img) return;
    const attr = (name, value) => ({ type: 'mdxJsxAttribute', name, value: String(value) });
    const { src: _, ...rest } = node.properties;
    parent.children.splice(index, 1, {
      type: 'mdxJsxFlowElement',
      name: 'AstroImage',
      attributes: [...Object.entries(rest).map(([k, v]) => attr(k, v)), attr('src', img.url), attr('width', img.width), attr('height', img.height)],
      children: [],
    });
  });
};

// @astrojs/mdx/dist/plugins.js と同じ順序と astro.config.mjs の shikiConfig
const processor = createProcessor({
  remarkPlugins: [remarkGfm, remarkSmartypants, remarkDropComponentImports, remarkCollectImages],
  rehypePlugins: [rehypeMetaString, [rehypeRaw, { passThrough: nodeTypes }], [rehypeShiki, { theme: 'github-dark', wrap: true, langs: [], themes: {}, langAlias: {}, transformers: [] }, ['math']], rehypeLocalImages, [rehypeHeadingIds, {}]],
  jsxImportSource: 'astro', format: 'mdx', mdExtensions: [], elementAttributeNameCase: 'html', outputFormat: 'function-body',
});

const zodMessage = (error) => error.issues.map((i) => `${i.path.join('.') || '(frontmatter)'}: ${i.message}`).join('\n');

async function compile({ slug, source, images }) {
  const { frontmatter, content } = parseFrontmatter(source, { frontmatter: 'empty-with-spaces' });
  const parsed = blogSchema.safeParse(frontmatter);
  if (!parsed.success) return { ok: false, error: `frontmatter が不正です\n${zodMessage(parsed.error)}` };
  const used = new Set();
  const file = new VFile({ value: content, path: `/src/blog/${slug}.mdx`, data: { astro: { frontmatter }, preview: { images, used } } });
  const code = String(await processor.process(file));
  const missing = [...used].filter((p) => !images[p]);
  if (missing.length) return { ok: false, missing, error: `画像が見つかりません\n${missing.join('\n')}` };
  const mod = await run(code, { jsx, jsxs, Fragment, baseUrl: self.location.href });
  const headings = file.data.astro.headings ?? [];
  const html = article(parsed.data, headings, render(mod.default({ components })));
  return { ok: true, html, images: [...used], headings };
}

self.onmessage = async ({ data }) => {
  let result;
  try {
    result = await compile(data);
  } catch (e) {
    result = { ok: false, error: String(e?.message ?? e) };
  }
  self.postMessage({ id: data.id, ...result });
};
