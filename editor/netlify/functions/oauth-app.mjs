// 実験 C 用の OAuth App ログイン。比較が終わったらこのファイルごと削除する
import { failure, finishLogin, startLogin } from '../lib/oauth.mjs';

const app = () => ({ kind: 'oauth-app', clientId: process.env.GITHUB_OAUTH_APP_CLIENT_ID, clientSecret: process.env.GITHUB_OAUTH_APP_CLIENT_SECRET, callbackPath: '/api/auth/oauth-app/callback', scope: 'public_repo' });
const routes = { '/api/auth/oauth-app/login': startLogin, '/api/auth/oauth-app/callback': finishLogin };

export default (req) => Promise.resolve(routes[new URL(req.url).pathname](req, app())).catch(failure);

export const config = { path: ['/api/auth/oauth-app/login', '/api/auth/oauth-app/callback'] };
