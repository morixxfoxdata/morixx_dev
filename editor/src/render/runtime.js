// astro/dist/runtime/server/{jsx.js,render/util.js} と同じ直列化をする文字列 JSX ランタイム
export const Fragment = Symbol('Fragment');
const RAW = Symbol('raw');
export const raw = (s) => ({ [RAW]: s });
export function jsx(type, props) { return { type, props }; }
export const jsxs = jsx;

const esc = (s) => String(s).replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[c]);
const attr = (s) => String(s).replace(/&/g, '&#38;').replace(/"/g, '&#34;');
const kebab = (k) => (k.toLowerCase() === k ? k : k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`));
const toStyleString = (o) => Object.entries(o).filter(([, v]) => (typeof v === 'string' && v.trim()) || typeof v === 'number')
  .map(([k, v]) => (k[0] !== '-' && k[1] !== '-' ? `${kebab(k)}:${v}` : `${k}:${v}`)).join(';');
const BOOL = /^(?:allowfullscreen|async|autofocus|autoplay|checked|controls|default|defer|disabled|disablepictureinpicture|disableremoteplayback|formnovalidate|hidden|inert|loop|muted|nomodule|novalidate|open|playsinline|readonly|required|reversed|scoped|seamless|selected|itemscope)$/i;
const VOID = /^(area|base|br|col|command|embed|hr|img|input|keygen|link|meta|param|source|track|wbr)$/i;
const isHttpUrl = (u) => { try { return ['http:', 'https:'].includes(new URL(u).protocol); } catch { return false; } };
export function addAttribute(value, key) {
  if (value == null) return '';
  if (key === 'style' && typeof value === 'object') return ` ${key}="${attr(toStyleString(value))}"`;
  if (key === 'className') return ` class="${attr(value)}"`;
  if (typeof value === 'string' && value.includes('&') && isHttpUrl(value)) return ` ${key}="${value}"`;
  if (BOOL.test(key)) return value ? ` ${key}` : '';
  if (value === '') return ` ${key}`;
  return ` ${key}="${attr(value)}"`;
}
export function render(node) {
  if (node == null || node === false || node === true) return node === 0 ? '0' : '';
  if (typeof node === 'string') return esc(node);
  if (typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(render).join('');
  if (node[RAW] !== undefined) return node[RAW];
  const { type, props } = node;
  if (type === Fragment) return render(props.children);
  if (typeof type === 'function') return render(type(props));
  const { children, ...rest } = props ?? {};
  let a = ''; for (const [k, v] of Object.entries(rest)) a += addAttribute(v, k);
  if ((children == null || children === '') && VOID.test(type)) return `<${type}${a}/>`;
  return `<${type}${a}>${children == null ? '' : render(children)}</${type}>`;
}
