// Cliente Bling v3 INDEPENDENTE para a conta LGG (3ª conta, separada de loja/indústria).
// Credenciais próprias (BLING_LGG_*) e tokens próprios, sem tocar nas outras conexões.
import { getConfig, setConfig } from './db.js';

const CLIENT_ID = process.env.BLING_LGG_CLIENT_ID || '';
const CLIENT_SECRET = process.env.BLING_LGG_CLIENT_SECRET || '';
const AUTHORIZE_URL = process.env.BLING_AUTHORIZE_URL || 'https://www.bling.com.br/Api/v3/oauth/authorize';
const TOKEN_URL = process.env.BLING_TOKEN_URL || 'https://www.bling.com.br/Api/v3/oauth/token';
const API_URL = process.env.BLING_API_URL || 'https://api.bling.com.br/Api/v3';

const TOKENS_KEY = 'bling_lgg_tokens';
const STATE_KEY = 'bling_lgg_state';
const RETURN_KEY = 'bling_lgg_return';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isHttpUrl = (u) => { try { const x = new URL(u); return x.protocol === 'http:' || x.protocol === 'https:'; } catch { return false; } };

export function lggConfigured() { return !!(CLIENT_ID && CLIENT_SECRET); }
function basicAuthHeader() { return 'Basic ' + Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64'); }

async function loadTokens() { const raw = await getConfig(TOKENS_KEY); try { return raw ? JSON.parse(raw) : null; } catch { return null; } }
async function saveTokens(t) { await setConfig(TOKENS_KEY, JSON.stringify(t)); }

export async function rememberReturnUrl(url) { if (isHttpUrl(url)) await setConfig(RETURN_KEY, String(url)); }
export async function resolveReturnUrl() {
  if (isHttpUrl(process.env.FRONTEND_URL)) return process.env.FRONTEND_URL;
  const r = await getConfig(RETURN_KEY);
  return isHttpUrl(r) ? r : null;
}

// ---- OAuth ----
export async function buildAuthUrl() {
  const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
  await setConfig(STATE_KEY, state);
  const u = new URL(AUTHORIZE_URL);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', CLIENT_ID);
  u.searchParams.set('state', state);
  return u.toString();
}
export async function checkState(state) { const saved = await getConfig(STATE_KEY); return !!state && !!saved && state === saved; }

async function requestToken(bodyParams) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Authorization': basicAuthHeader(), 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json', 'enable-jwt': '1' },
    body: new URLSearchParams(bodyParams).toString(),
  });
  if (!res.ok) { const txt = await res.text().catch(() => ''); throw new Error(`Bling token ${res.status}: ${txt.slice(0, 300)}`); }
  const j = await res.json();
  const tokens = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (Number(j.expires_in || 21600) * 1000) - 60000 };
  await saveTokens(tokens);
  return tokens;
}
export async function exchangeCode(code) { return requestToken({ grant_type: 'authorization_code', code }); }
async function refreshTokens(refresh_token) { return requestToken({ grant_type: 'refresh_token', refresh_token }); }

// Renovação serializada (evita queimar o refresh token com chamadas concorrentes).
let _refreshing = null;
async function refreshTokenSafe() {
  if (_refreshing) return _refreshing;
  _refreshing = (async () => {
    const t = await loadTokens();
    if (!t || !t.refresh_token) return null;
    if (t.access_token && Date.now() < t.expires_at) return t.access_token;
    try { const nt = await refreshTokens(t.refresh_token); _lastRefreshError = null; return nt.access_token || null; }
    catch (e) { _lastRefreshError = e.message; console.error('[bling-lgg] refresh falhou:', e.message); return null; }
  })();
  try { return await _refreshing; } finally { _refreshing = null; }
}
let _lastRefreshError = null;

// Diagnóstico: por que a LGG não conecta (abre no navegador, sem login).
export async function diagnostico() {
  const t = await loadTokens();
  const out = {
    configurado: lggConfigured(),
    client_id_final: CLIENT_ID ? ('…' + CLIENT_ID.slice(-6)) : '(vazio)',
    tem_refresh_token: !!(t && t.refresh_token),
    access_valido: !!(t && t.access_token && Date.now() < t.expires_at),
  };
  const r = await blingGetRaw('/pedidos/vendas?pagina=1&limite=1');
  out.teste_status = r.status; // 200 ok · 401 token rejeitado · 0 não conseguiu token
  out.teste_ok = r.ok;
  out.ultimo_erro_refresh = _lastRefreshError;
  return out;
}

async function getAccessToken() {
  if (!lggConfigured()) return null;
  const t = await loadTokens();
  if (!t || !t.refresh_token) return null;
  if (!t.access_token || Date.now() >= t.expires_at) return refreshTokenSafe();
  return t.access_token;
}

export async function isConnected() { const t = await loadTokens(); return !!(t && t.refresh_token); }
export async function status() { return { configured: lggConfigured(), connected: await isConnected() }; }

// ---- Pacing + GET (pronto para a fila de filamentos ler pedidos) ----
let _lastReq = 0;
const _MIN_GAP = 360;
async function paceGate() { const wait = _lastReq + _MIN_GAP - Date.now(); if (wait > 0) await sleep(wait); _lastReq = Date.now(); }

export async function blingGetRaw(path) {
  let at = await getAccessToken();
  if (!at) return { ok: false, status: 0, data: null };
  const doFetch = async (token) => { await paceGate(); return fetch(API_URL + path, { headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/json' } }); };
  try {
    let res = await doFetch(at);
    if (res.status === 401) { try { const novo = await refreshTokenSafe(); if (novo) { at = novo; res = await doFetch(at); } } catch {} }
    let tent = 0;
    while (res.status === 429 && tent < 4) { await sleep(1200); res = await doFetch(at); tent++; }
    let data = null; try { data = await res.json(); } catch {}
    return { ok: res.ok, status: res.status, data };
  } catch (e) { return { ok: false, status: 0, data: null, error: e.message }; }
}
export async function blingGet(path) { const r = await blingGetRaw(path); return r.ok ? r.data : null; }
