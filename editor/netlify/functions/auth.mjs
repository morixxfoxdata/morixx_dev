// GitHub App でのログイン、トークンの更新、ログアウト
import { failure, finishLogin, startLogin } from '../lib/oauth.mjs';
import { clearSessionCookie, exchangeToken, isAllowed, json, readSession, sessionCookie, sessionFrom } from '../lib/session.mjs';

const app = () => ({ kind: 'app', clientId: process.env.GITHUB_APP_CLIENT_ID, clientSecret: process.env.GITHUB_APP_CLIENT_SECRET, callbackPath: '/api/auth/callback' });
// 期限まで10分を切ったら更新する
const REFRESH_MARGIN = 10 * 60 * 1000;

// エディタは起動時と定期的にここを呼ぶ。リフレッシュトークンは使い捨てなので、更新はここ一か所でだけ行う
async function current(req) {
  let session = readSession(req);
  if (!session) return json(401, { error: 'ログインしていません' });
  if (!isAllowed(session)) return json(403, { error: 'このアカウントには権限がありません' });
  const headers = {};
  if (session.exp && session.exp - Date.now() < REFRESH_MARGIN) {
    try {
      const { clientId, clientSecret } = app();
      const tokens = await exchangeToken({ client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token', refresh_token: session.refresh });
      session = sessionFrom({ id: session.uid, login: session.login }, tokens, session.kind);
      headers['Set-Cookie'] = sessionCookie(req, session);
    } catch {
      return json(401, { error: 'ログインの期限が切れました。もう一度ログインしてください' }, { 'Set-Cookie': clearSessionCookie(req) });
    }
  }
  return json(200, { login: session.login, uid: session.uid, kind: session.kind, exp: session.exp }, headers);
}

const logout = async (req) => new Response(null, { status: 302, headers: { Location: '/', 'Set-Cookie': clearSessionCookie(req) } });

const routes = { '/api/auth/login': startLogin, '/api/auth/callback': finishLogin, '/api/auth/session': current, '/api/auth/logout': logout };

export default (req) => Promise.resolve(routes[new URL(req.url).pathname](req, app())).catch(failure);

export const config = { path: ['/api/auth/login', '/api/auth/callback', '/api/auth/session', '/api/auth/logout'] };
