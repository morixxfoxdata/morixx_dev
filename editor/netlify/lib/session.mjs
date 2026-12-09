// セッションは SESSION_SECRET で暗号化した httpOnly クッキーに入れる（AES-256-GCM）
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export const SESSION_COOKIE = 'ed_session';
const key = () => createHash('sha256').update(process.env.SESSION_SECRET ?? '').digest();

export function seal(data) {
  if (!process.env.SESSION_SECRET) throw new Error('SESSION_SECRET が未設定です');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url');
}

export function unseal(text) {
  try {
    const buf = Buffer.from(text, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key(), buf.subarray(0, 12));
    decipher.setAuthTag(buf.subarray(buf.length - 16));
    return JSON.parse(Buffer.concat([decipher.update(buf.subarray(12, buf.length - 16)), decipher.final()]).toString('utf8'));
  } catch {
    return null;
  }
}

export const readCookie = (req, name) => req.headers.get('cookie')?.split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1) ?? null;

export function cookie(req, name, value, maxAge, path = '/') {
  const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
  return `${name}=${value}; Path=${path}; Max-Age=${Math.max(0, Math.floor(maxAge))}; HttpOnly; SameSite=Lax${secure}`;
}

export const readSession = (req) => {
  const raw = readCookie(req, SESSION_COOKIE);
  return raw ? unseal(raw) : null;
};

// トークンの応答からセッションを作る。exp と refreshExp は ms のエポック（OAuth App のトークンは期限なし）
export function sessionFrom(user, tokens, kind) {
  const now = Date.now();
  return {
    kind, uid: user.id, login: user.login, token: tokens.access_token,
    exp: tokens.expires_in ? now + tokens.expires_in * 1000 : null,
    refresh: tokens.refresh_token ?? null,
    refreshExp: tokens.refresh_token_expires_in ? now + tokens.refresh_token_expires_in * 1000 : null,
  };
}

export const sessionCookie = (req, session) => cookie(req, SESSION_COOKIE, seal(session), session.refreshExp ? (session.refreshExp - Date.now()) / 1000 : 30 * 24 * 3600);
export const clearSessionCookie = (req) => cookie(req, SESSION_COOKIE, '', 0);

export const json = (status, body, headers = {}) => Response.json(body, { status, headers });

export const isAllowed = (session) => session && String(session.uid) === String(process.env.ALLOWED_GITHUB_USER_ID);

// ログイン済みかつ許可ユーザーならセッションを返し、そうでなければ拒否の Response を返す
export function requireUser(req) {
  const session = readSession(req);
  if (!session) return json(401, { error: 'ログインしていません' });
  if (!isAllowed(session)) return json(403, { error: 'このアカウントには権限がありません' });
  return session;
}

export async function githubUser(token) {
  const res = await fetch('https://api.github.com/user', { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'morixx-dev-editor' } });
  if (!res.ok) throw new Error(`GitHub /user が ${res.status} を返しました`);
  return res.json();
}

export async function exchangeToken(params) {
  const res = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error_description ?? data.error ?? `HTTP ${res.status}`);
  return data;
}

export const randomState = () => randomBytes(16).toString('hex');

export const page = (status, message, headers = {}) => new Response(`<!doctype html><meta charset="utf-8"><title>morixx.dev エディタ</title><p>${message}</p><p><a href="/">戻る</a></p>`, { status, headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
