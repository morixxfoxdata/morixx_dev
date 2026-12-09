// 画像はコミット前にブラウザで縮小・再エンコードする（長辺 2400px まで。再エンコードで位置情報などのメタデータも落ちる）
export const MAX_EDGE = 2400;
const EXT = { 'image/png': 'png', 'image/webp': 'webp', 'image/jpeg': 'jpg' };
const TYPE = Object.fromEntries(Object.entries(EXT).map(([t, e]) => [e, t]));

export async function prepareImage(file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
  const type = EXT[file.type] ? file.type : 'image/jpeg';
  const blob = await canvas.convertToBlob({ type, quality: 0.88 });
  return { bytes: new Uint8Array(await blob.arrayBuffer()), width, height, ext: EXT[type] };
}

// ファイル名は英小文字・数字・ハイフンに揃え、既にある名前とは重ならないようにする
export function safeName(name, ext, taken) {
  const stem = name.replace(/\.[^.]+$/, '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'image';
  let candidate = `${stem}.${ext}`;
  for (let i = 2; taken(candidate); i++) candidate = `${stem}-${i}.${ext}`;
  return candidate;
}

export async function toPreviewImage(bytes, path) {
  const blob = new Blob([bytes], { type: TYPE[path.split('.').pop().toLowerCase()] ?? 'application/octet-stream' });
  const { width, height } = await createImageBitmap(blob);
  return { url: URL.createObjectURL(blob), width, height };
}
