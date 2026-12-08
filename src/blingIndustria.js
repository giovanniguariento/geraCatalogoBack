// Cliente Bling v3 INDEPENDENTE para a Indústria de Filamentos (conta separada da loja).
// Credenciais próprias (BLING_IND_*) e tokens próprios, sem tocar na conexão da loja.
import { getConfig, setConfig } from './db.js';

const CLIENT_ID = process.env.BLING_IND_CLIENT_ID || '';
const CLIENT_SECRET = process.env.BLING_IND_CLIENT_SECRET || '';
const AUTHORIZE_URL = process.env.BLING_AUTHORIZE_URL || 'https://www.bling.com.br/Api/v3/oauth/authorize';
const TOKEN_URL = process.env.BLING_TOKEN_URL || 'https://www.bling.com.br/Api/v3/oauth/token';
const API_URL = process.env.BLING_API_URL || 'https://api.bling.com.br/Api/v3';

const TOKENS_KEY = 'bling_ind_tokens';
const STATE_KEY = 'bling_ind_state';
const RETURN_KEY = 'bling_ind_return';
const DEPOSITO_KEY = 'bling_ind_deposito';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isHttpUrl = (u) => { try { const x = new URL(u); return x.protocol === 'http:' || x.protocol === 'https:'; } catch { return false; } };

export function industriaConfigured() { return !!(CLIENT_ID && CLIENT_SECRET); }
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
    try { const nt = await refreshTokens(t.refresh_token); return nt.access_token || null; }
    catch (e) { console.error('[bling-ind] refresh falhou:', e.message); return null; }
  })();
  try { return await _refreshing; } finally { _refreshing = null; }
}

async function getAccessToken() {
  if (!industriaConfigured()) return null;
  const t = await loadTokens();
  if (!t || !t.refresh_token) return null;
  if (!t.access_token || Date.now() >= t.expires_at) return refreshTokenSafe();
  return t.access_token;
}

export async function isConnected() { const t = await loadTokens(); return !!(t && t.refresh_token); }
export async function status() {
  return { configured: industriaConfigured(), connected: await isConnected() };
}

// ---- Pacing + GET/SEND ----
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

async function blingSend(path, method, body) {
  let at = await getAccessToken();
  if (!at) return { ok: false, status: 0, error: 'Bling Indústria não conectado' };
  const doFetch = async (token) => { await paceGate(); return fetch(API_URL + path, { method, headers: { 'Authorization': 'Bearer ' + token, 'Accept': 'application/json', 'Content-Type': 'application/json' }, body: body != null ? JSON.stringify(body) : undefined }); };
  try {
    let res = await doFetch(at);
    if (res.status === 401) { try { const novo = await refreshTokenSafe(); if (novo) { at = novo; res = await doFetch(at); } } catch {} }
    let tent = 0;
    while (res.status === 429 && tent < 4) { await sleep(1200); res = await doFetch(at); tent++; }
    let data = null; try { data = await res.json(); } catch {}
    if (!res.ok) {
      const msg = (data && data.error && (data.error.description || data.error.message))
        || (data && Array.isArray(data.errors) && data.errors[0] && (data.errors[0].message || data.errors[0].msg))
        || `Bling respondeu ${res.status}`;
      return { ok: false, status: res.status, data, error: msg };
    }
    return { ok: true, status: res.status, data };
  } catch (e) { return { ok: false, status: 0, error: e.message }; }
}

// ---- Depósito ----
export async function listDepositos() {
  const j = await blingGet('/depositos');
  return ((j && j.data) || []).map((d) => ({ id: d.id, descricao: d.descricao || '', padrao: !!d.padrao }));
}
export async function getDefaultDepositoId() {
  const saved = await getConfig(DEPOSITO_KEY);
  if (saved) return Number(saved);
  const deps = await listDepositos();
  if (!deps.length) return null;
  const chosen = deps.find((d) => d.padrao) || deps[0];
  await setConfig(DEPOSITO_KEY, String(chosen.id));
  return chosen.id;
}
export async function setDepositoId(id) { await setConfig(DEPOSITO_KEY, String(Number(id))); return Number(id); }

// ---- Produtos (para vincular cores) ----
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
let _idxCache = { at: 0, items: [] };
async function getProdutoIndex() {
  if (Date.now() - _idxCache.at < 10 * 60 * 1000 && _idxCache.items.length) return _idxCache.items;
  const items = [];
  for (let pagina = 1; pagina <= 50; pagina++) {
    const j = await blingGet('/produtos?pagina=' + pagina + '&limite=100');
    const arr = (j && j.data) || [];
    if (!arr.length) break;
    for (const p of arr) items.push({ id: p.id, nome: p.nome || '', codigo: p.codigo || '', gtin: p.gtin || '' });
    if (arr.length < 100) break;
  }
  if (items.length) _idxCache = { at: Date.now(), items };
  return items;
}
export async function searchProdutos(q) {
  if (!q || !q.trim()) return [];
  const nq = norm(q);
  const idx = await getProdutoIndex();
  return idx.filter((p) => norm(p.nome).includes(nq) || norm(p.codigo).includes(nq)).slice(0, 20);
}

// ---- Saldos ----
export async function readSaldos(ids) {
  const map = {}; let st = 200;
  ids = ids.filter(Boolean);
  if (!ids.length) return { map, status: st };
  // divide em lotes pra não estourar a URL
  for (let i = 0; i < ids.length; i += 40) {
    const lote = ids.slice(i, i + 40);
    const qs = lote.map((id) => 'idsProdutos[]=' + encodeURIComponent(id)).join('&');
    const r = await blingGetRaw('/estoques/saldos?' + qs);
    st = r.status;
    const arr = (r.data && r.data.data) || [];
    for (const row of arr) {
      const pid = (row.produto && row.produto.id) ?? row.idProduto ?? row.produtoId ?? row.id;
      const saldo = row.saldoFisicoTotal != null ? row.saldoFisicoTotal
        : row.saldoVirtualTotal != null ? row.saldoVirtualTotal
        : Array.isArray(row.depositos) ? row.depositos.reduce((s, d) => s + (Number(d.saldoFisico) || 0), 0) : null;
      if (pid != null) map[pid] = saldo != null ? Number(saldo) : null;
    }
    if (lote.length === 1 && !(lote[0] in map) && arr.length === 1) {
      const s = arr[0].saldoFisicoTotal ?? arr[0].saldoVirtualTotal ?? null;
      if (s != null) map[lote[0]] = Number(s);
    }
  }
  return { map, status: st };
}

// ---- Lançar entrada de produção no estoque ----
export async function lancarEntrada({ produtoId, quantidade, obs }) {
  produtoId = Number(produtoId);
  quantidade = Math.round((Number(quantidade) || 0) * 1000) / 1000;
  if (!produtoId) throw new Error('Produto inválido');
  if (!(quantidade > 0)) throw new Error('Quantidade inválida');
  const depId = await getDefaultDepositoId();
  if (!depId) throw new Error('Nenhum depósito encontrado no Bling Indústria');
  const r = await blingSend('/estoques', 'POST', {
    deposito: { id: depId }, operacao: 'E', produto: { id: produtoId }, quantidade,
    observacoes: obs || 'Produção via app',
  });
  if (!r.ok) throw new Error(r.error || 'Falha ao lançar no Bling');
  return true;
}
