// PostLayout の <article> 外枠（見出し、日付、タグ、目次）を再現する
import { addAttribute } from './runtime.js';

const esc = (s) => String(s).replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[c]);
// 本番のビルドは UTC で動くので、閲覧者のタイムゾーンではなく UTC で日付を出す
const fmtDate = (d) => `<time${addAttribute(d.toISOString(), 'datetime')}> ${esc(d.toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }))} </time>`;
const tagCls = 'inline-block px-3 py-1 text-sm bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 rounded-full hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors';

export function article(data, headings, contentHtml) {
  const tagList = data.tags.length > 0 ? `<div class="flex flex-wrap gap-2"> ${data.tags.map((t) => `<a${addAttribute(`/tags/${t}`, 'href')} class="${tagCls}">\n#${esc(t)} </a>`).join('')} </div>` : '';
  const toc = headings.filter((h) => h.depth >= 2 && h.depth <= 3);
  const tocHtml = toc.length > 0 ? `<nav class="toc not-prose" aria-label="目次"><details class="toc-details" open><summary class="toc-summary">目次</summary><ul class="toc-list">${toc.map((h) => `<li${addAttribute(`toc-item toc-depth-${h.depth}`, 'class')}><a${addAttribute(`#${h.slug}`, 'href')} class="toc-link">${esc(h.text)}</a></li>`).join('')}</ul></details></nav>` : '';
  const updated = data.updatedDate ? `<span class="ml-2">
(更新: ${fmtDate(data.updatedDate)})
</span>` : '';
  return `<article class="prose prose-lg prose-gray max-w-none"> <header class="mb-8 not-prose"> <h1 class="text-3xl font-bold text-gray-900 dark:text-white mb-2">${esc(data.title)}</h1> <div class="text-gray-600 dark:text-gray-300 text-sm mb-4"> ${fmtDate(data.pubDate)} ${updated} </div> ${tagList} </header> ${tocHtml}  ${contentHtml}  </article>`;
}
