// GitHub の OAuth の開始とコールバック。GitHub App と OAuth App（実験 C）で共有する
import { cookie, exchangeToken, githubUser, isAllowed, page, randomState, readCookie, sessionCookie, sessionFrom } from './session.mjs';

// app: { kind, clientId, clientSecret, callbackPath, scope? }
const stateCookie = (app) => `ed_state_${app.kind.replace(/\W/g, '_')}`;

export function startLogin(req, app) {
  const state = randomState();
  const url = new URL('https://github.com/login/oauth/authorize');
  url.searchParams.set('client_id', app.clientId);
  url.searchParams.set('redirect_uri', new URL(app.callbackPath, req.url).href);
  if (app.scope) url.searchParams.set('scope', app.scope);
  url.searchParams.set('state', state);
  return new Response(null, { status: 302, headers: { Location: url.href, 'Set-Cookie': cookie(req, stateCookie(app), state, 600, app.callbackPath) } });
}

export async function finishLogin(req, app) {
  const params = new URL(req.url).searchParams;
  const expected = readCookie(req, stateCookie(app));
  if (!expected || params.get('state') !== expected) return page(400, 'ログインの状態が一致しません。もう一度ログインしてください。');
  const tokens = await exchangeToken({ client_id: app.clientId, client_secret: app.clientSecret, code: params.get('code'), redirect_uri: new URL(app.callbackPath, req.url).href });
  const session = sessionFrom(await githubUser(tokens.access_token), tokens, app.kind);
  const clearState = cookie(req, stateCookie(app), '', 0, app.callbackPath);
  // 許可リストにないユーザーにはセッションを発行しない
  if (!isAllowed(session)) return page(403, `${session.login} にはこのエディタを使う権限がありません。`, { 'Set-Cookie': clearState });
  const headers = new Headers({ Location: '/' });
  headers.append('Set-Cookie', clearState);
  headers.append('Set-Cookie', sessionCookie(req, session));
  return new Response(null, { status: 302, headers });
}

export const failure = (e) => page(502, `GitHub との通信に失敗しました: ${String(e.message).replace(/[<>&]/g, '')}`);
