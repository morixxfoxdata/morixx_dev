// src/components/*.astro と astro:assets の <Image> が出力する HTML を再現する。パレット部品を足したらここにも足す
import { raw, addAttribute } from './runtime.js';

const esc = (s) => String(s).replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[c]);

export function LinkCard({ url, title }) {
  const domain = new URL(url).hostname;
  const faviconUrl = `https://www.google.com/s2/favicons?domain=${domain}&sz=32`;
  return raw(`<a${addAttribute(url, 'href')} target="_blank" rel="noopener noreferrer" class="link-card not-prose"> <img${addAttribute(faviconUrl, 'src')} alt="" width="20" height="20" class="link-card-icon" loading="lazy"> <span class="link-card-content"> <span class="link-card-title">${esc(title)}</span> <span class="link-card-domain">${esc(domain)}</span> </span> </a>`);
}

export function AstroImage({ src, alt, title, width, height }) {
  return raw(`<img${addAttribute(src, 'src')}${addAttribute(alt, 'alt')}${addAttribute(title, 'title')} loading="lazy" decoding="async" fetchpriority="auto"${addAttribute(width, 'width')}${addAttribute(height, 'height')}>`);
}

export const components = { LinkCard, AstroImage };
