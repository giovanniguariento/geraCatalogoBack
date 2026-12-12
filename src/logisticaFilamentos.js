// Logística de Filamentos: varre pedidos em aberto (15) e em andamento (6) das 3 contas
// (Boreal, Cactus, LGG), pega os itens com "filamento" no nome, extrai COR + TIPO do nome
// e monta duas visões: por cor (para separar o material) e por pedido (para separar 1 a 1).
import { blingGet as lojaGet, blingGetRaw as lojaRaw, isConnected as lojaConn, listFilamentosCadastrados } from './bling.js';
import { blingGet as indGet, blingGetRaw as indRaw, isConnected as indConn } from './blingIndustria.js';
import { blingGet as lggGet, blingGetRaw as lggRaw, isConnected as lggConn } from './blingLgg.js';
import { getConfig, setConfig } from './db.js';

const CONCL_KEY = 'logistica_concluidos';
async function readConcluidos() {
  const raw = await getConfig(CONCL_KEY);
  try { const o = raw ? JSON.parse(raw) : {}; return { orders: new Set(o.orders || []), parts: new Set(o.parts || []) }; }
  catch { return { orders: new Set(), parts: new Set() }; }
}
async function writeConcluidos(c) { await setConfig(CONCL_KEY, JSON.stringify({ orders: [...c.orders], parts: [...c.parts] })); }
const oKey = (conta, id) => conta + ':' + id;
const pKey = (conta, id, key) => conta + ':' + id + '::' + key;

// Cores personalizadas cadastradas pelo usuário (ex.: "Inox V-Silk"). Ganham prioridade e vão verbatim.
const CORES_KEY = 'logistica_cores_custom';
let _customCores = [];
async function readCoresCustom() { const raw = await getConfig(CORES_KEY); try { return raw ? JSON.parse(raw) : []; } catch { return []; } }
async function writeCoresCustom(list) { await setConfig(CORES_KEY, JSON.stringify(list)); }
async function loadCustom() { const l = await readCoresCustom(); _customCores = [...l].sort((a, b) => String(b).length - String(a).length); return l; }

// Situações consideradas (ids do Bling): 15 = em aberto, 6 = em andamento.
const SITUACOES = (process.env.LOGISTICA_SITUACOES || '15,6').split(',').map((s) => s.trim()).filter(Boolean);

// Mapeamento conta -> rótulo. Se a loja/indústria estiverem trocadas, basta ajustar aqui.
const CONTAS = [
  { id: 'boreal', nome: 'Boreal', get: lojaGet, raw: lojaRaw, connected: lojaConn },
  { id: 'cactus', nome: 'Cactus', get: indGet, raw: indRaw, connected: indConn },
  { id: 'lgg', nome: 'LGG', get: lggGet, raw: lggRaw, connected: lggConn },
];

const CACHE_TTL = Number(process.env.LOGISTICA_CACHE_MS) || (3 * 60 * 1000);
let _cache = { at: 0, data: null };

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const temFilamento = (nome) => norm(nome).includes('filamento');

// Dicionários (do mais específico para o mais genérico — casa o maior primeiro).
const MATERIAIS = [
  'PLA Wood', 'PLA Madeira', 'PLA+', 'PLA Plus', 'PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'Nylon', 'PC', 'HIPS', 'PVA',
];
const CORES = [
  'Azul Marinho', 'Azul Bebe', 'Azul Ceu', 'Azul Royal', 'Azul Tiffany', 'Verde Agua', 'Verde Limao', 'Verde Militar', 'Verde Bandeira', 'Verde Neon',
  'Rosa Bebe', 'Rosa Neon', 'Amarelo Neon', 'Laranja Neon', 'Vermelho Neon',
  'Branco', 'Preto', 'Cinza', 'Grafite', 'Chumbo', 'Prata', 'Prateado', 'Dourado', 'Ouro', 'Cobre', 'Bronze',
  'Vermelho', 'Vinho', 'Bordo', 'Azul', 'Verde', 'Amarelo', 'Laranja', 'Roxo', 'Lilas', 'Violeta', 'Rosa', 'Pink', 'Magenta', 'Salmao',
  'Marrom', 'Bege', 'Nude', 'Caramelo', 'Chocolate', 'Creme', 'Gelo', 'Marfim', 'Natural', 'Transparente', 'Cristal', 'Fume',
  'Ciano', 'Turquesa', 'Tiffany', 'Coral', 'Fucsia', 'Oliva', 'Mostarda', 'Terracota', 'Pessego',
];

function acharNoNome(lista, nome) {
  const n = ' ' + norm(nome).replace(/[^a-z0-9+]+/g, ' ') + ' ';
  for (const termo of lista) {
    const t = norm(termo).replace(/[^a-z0-9+]+/g, ' ');
    if (n.includes(' ' + t + ' ')) return termo; // casa palavra inteira
  }
  for (const termo of lista) { if (norm(nome).includes(norm(termo))) return termo; } // fallback (PLA+ etc.)
  return null;
}

// Acabamento: Velvet, VSilk (silk/seda) ou Sólido (quando não há velvet/silk).
function detectAcab(text) {
  const n = ' ' + norm(text).replace(/[^a-z0-9]+/g, ' ') + ' ';
  if (n.includes(' velvet ')) return 'Velvet';
  if (n.includes(' vsilk ') || n.includes(' v silk ') || n.includes(' silk ') || n.includes(' seda ')) return 'VSilk';
  return null; // null = decidir depois (padrão Sólido quando há cor)
}

// Analisa um item (nome + sku), com fallback no catálogo do estoque (por SKU ou nome).
function parseItem(nome, sku, catIndex) {
  const base = String(nome || '') + ' ' + String(sku || '');
  let tipo = acharNoNome(MATERIAIS, base) || '';
  // cores personalizadas têm prioridade e são usadas verbatim (podem já incluir o acabamento)
  const custom = _customCores.length ? acharNoNome(_customCores, base) : null;
  if (custom) {
    const lbl = [tipo, custom].filter(Boolean).join(' ');
    return { tipo, cor: custom, acab: '', label: lbl, key: norm(tipo) + '|' + norm(custom) + '|' };
  }
  let cor = acharNoNome(CORES, base) || '';
  let acab = detectAcab(base);
  if ((!cor || acab === null) && catIndex) {
    const hit = catIndex.bySku.get(norm(sku)) || catIndex.byName.get(norm(nome)) || null;
    if (hit) { if (!cor) { cor = hit.cor; tipo = tipo || hit.tipo; } if (acab === null) acab = hit.acab; }
  }
  const acabF = cor ? (acab || 'Sólido') : null;
  const label = cor ? [tipo, cor, acabF].filter(Boolean).join(' ') : 'Sem cor identificada';
  const key = cor ? (norm(tipo) + '|' + norm(cor) + '|' + norm(acabF)) : 'semcor';
  return { tipo, cor, acab: acabF, label, key };
}

// Monta um índice do catálogo do estoque (loja) para mapear cores/acabamentos por SKU ou nome.
async function buildCatalogo() {
  await loadCustom();
  let lista = [];
  try { lista = await listFilamentosCadastrados(); } catch {}
  const bySku = new Map(); const byName = new Map();
  for (const f of (lista || [])) {
    const p = parseItem(f.nome || '', f.sku || '', null);
    if (!p.cor) continue;
    const e = { cor: p.cor, acab: p.acab, tipo: p.tipo };
    const sk = norm(f.sku); const nm = norm(f.nome);
    if (sk) bySku.set(sk, e);
    if (nm) byName.set(nm, e);
  }
  return { bySku, byName };
}

async function itensPedido(get, id) {
  const j = await get('/pedidos/vendas/' + id);
  const raw = j && j.data && Array.isArray(j.data.itens) ? j.data.itens : [];
  return raw.map((it) => ({ nome: it.descricao || '', qtd: Number(it.quantidade) || 0, codigo: String(it.codigo || '').trim() }));
}

// Lista pedidos usando o GET cru (raw) pra detectar erro de autenticação (ex.: token expirado).
async function listarPedidos(raw) {
  const out = [];
  for (let pagina = 1; pagina <= 50; pagina++) {
    const p = new URLSearchParams({ pagina: String(pagina), limite: '100' });
    for (const s of SITUACOES) p.append('idsSituacoes[]', String(s));
    const r = await raw('/pedidos/vendas?' + p.toString());
    if (!r.ok) {
      if (pagina === 1) throw new Error(r.status === 401 || r.status === 0 ? 'Sem autenticação — reconecte a conta.' : ('Bling respondeu ' + r.status));
      break;
    }
    const arr = r.data && Array.isArray(r.data.data) ? r.data.data : [];
    if (!arr.length) break;
    out.push(...arr);
    if (arr.length < 100) break;
  }
  return out;
}

function montar(resultados, catIndex, concl) {
  const todos = resultados.flatMap((r) => r.pedidos);
  const feito = (ped, key) => concl && (concl.orders.has(oKey(ped.conta, ped.id)) || concl.parts.has(pKey(ped.conta, ped.id, key)));

  // ---- por cor (cor + tipo + acabamento) ----
  const buckets = new Map();
  for (const ped of todos) {
    const porBucket = new Map(); // mescla itens do mesmo balde dentro do mesmo pedido
    for (const it of ped.filam) {
      const p = parseItem(it.nome, it.codigo, catIndex);
      if (feito(ped, p.key)) continue; // já separado (concluído)
      const cur = porBucket.get(p.key) || { key: p.key, tipo: p.tipo, cor: p.cor, acab: p.acab, label: p.label, qtd: 0 };
      cur.qtd += it.qtd; porBucket.set(p.key, cur);
    }
    for (const [key, info] of porBucket) {
      let b = buckets.get(key);
      if (!b) { b = { key, tipo: info.tipo, cor: info.cor, acab: info.acab, label: info.label, total: 0, contas: new Set(), pedidos: [] }; buckets.set(key, b); }
      b.total += info.qtd;
      b.contas.add(ped.conta);
      b.pedidos.push({ id: ped.id, numero: ped.numero, cliente: ped.cliente, conta: ped.conta, contaNome: ped.contaNome, situacaoId: ped.situacaoId, data: ped.data, qtd: info.qtd });
    }
  }
  const cores = [...buckets.values()]
    .map((b) => ({ key: b.key, tipo: b.tipo, cor: b.cor, acab: b.acab, label: b.label, total: b.total, nPedidos: b.pedidos.length, contas: [...b.contas], pedidos: b.pedidos }))
    .sort((a, b) => {
      if (a.key === 'semcor') return 1; if (b.key === 'semcor') return -1; // "Sem cor" sempre por último
      return b.total - a.total || a.label.localeCompare(b.label);
    });

  // ---- por pedido (exclui o que já foi concluído) ----
  const pedidos = todos
    .map((p) => {
      const restante = p.filam.filter((it) => !feito(p, parseItem(it.nome, it.codigo, catIndex).key));
      if (!restante.length) return null; // pedido totalmente separado some da fila
      return {
        id: p.id, numero: p.numero, numeroLoja: p.numeroLoja, cliente: p.cliente,
        conta: p.conta, contaNome: p.contaNome, situacaoId: p.situacaoId, data: p.data,
        rolos: restante.reduce((s, it) => s + it.qtd, 0),
        itens: p.itens.map((it) => ({ nome: it.nome, qtd: it.qtd, filamento: temFilamento(it.nome) })),
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.rolos - a.rolos || String(b.numero).localeCompare(String(a.numero)));

  const totalRolos = cores.reduce((s, c) => s + c.total, 0);
  return {
    contas: resultados.map((r) => ({ id: r.id, nome: r.nome, connected: r.connected, erro: r.erro || null, pedidos: r.pedidos.length, stats: r.stats || null })),
    resumo: { rolos: totalRolos, cores: cores.filter((c) => c.key !== 'semcor').length, pedidos: pedidos.length },
    cores, pedidos,
    situacoes: SITUACOES,
    geradoEm: new Date().toISOString(),
  };
}

// Mapa id->nome do canal/loja de cada conta (p/ identificar Amazon FBA).
async function fetchLojas(get) {
  const map = new Map();
  try {
    for (let pagina = 1; pagina <= 5; pagina++) {
      const j = await get('/lojas?pagina=' + pagina + '&limite=100');
      const arr = j && Array.isArray(j.data) ? j.data : [];
      if (!arr.length) break;
      for (const lj of arr) map.set(String(lj.id), norm(lj.nome || ''));
      if (arr.length < 100) break;
    }
  } catch {}
  return map;
}

// Data de hoje no fuso de São Paulo, formato YYYY-MM-DD.
function hojeSP() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

// Atendidos (status 9) que SAÍRAM hoje — entram na fila junto dos abertos até serem concluídos.
async function listarAtendidosHoje(raw) {
  const hoje = hojeSP();
  const out = [];
  for (let pagina = 1; pagina <= 10; pagina++) {
    const p = new URLSearchParams({ dataSaidaInicial: hoje, dataSaidaFinal: hoje, pagina: String(pagina), limite: '100' });
    p.append('idsSituacoes[]', '9');
    const r = await raw('/pedidos/vendas?' + p.toString());
    if (!r.ok) break;
    const rows = r.data && Array.isArray(r.data.data) ? r.data.data : [];
    if (!rows.length) break;
    for (const o of rows) { const d = String(o.dataSaida || o.data || '').slice(0, 10); if (d === hoje) out.push(o); }
    if (rows.length < 100) break;
  }
  return out;
}

// ---- Busca em segundo plano (job + progresso), pra não travar a requisição ----
let _job = null; // { id, status, feito, total, data, error, at }

async function computar(onProgress) {
  // 1) lista os pedidos de cada conta: abertos/andamento (backlog) + atendidos do dia
  const listas = await Promise.all(CONTAS.map(async (conta) => {
    let connected = false; try { connected = await conta.connected(); } catch {}
    if (!connected) return { conta, connected: false, erro: 'Conta não conectada', orders: [] };
    try {
      const abertos = await listarPedidos(conta.raw);
      const atendHoje = await listarAtendidosHoje(conta.raw).catch(() => []);
      const byId = new Map();
      for (const o of [...abertos, ...atendHoje]) byId.set(String(o.id), o);
      return { conta, connected: true, erro: null, orders: [...byId.values()] };
    } catch (e) { return { conta, connected: false, erro: String(e.message || e), orders: [] }; }
  }));
  const total = listas.reduce((s, l) => s + l.orders.length, 0);
  let feito = 0;
  const tick = () => { if (onProgress) onProgress({ feito, total }); };
  tick();

  // 2) para cada pedido, lê os itens (contas em paralelo; dentro da conta, serializado pelo pacing)
  const resultados = await Promise.all(listas.map(async (l) => {
    const pedidos = [];
    const st = { listados: l.orders.length, semFilamento: 0, mascarados: 0, fba: 0, incluidos: 0 };
    const lojas = l.connected ? await fetchLojas(l.conta.get) : new Map();
    for (const o of l.orders) {
      try {
        const itens = await itensPedido(l.conta.get, o.id);
        const filam = itens.filter((it) => temFilamento(it.nome));
        const cliente = (o.contato && o.contato.nome) || '';
        const lojaNome = lojas.get(String(o.loja && o.loja.id)) || '';
        const fba = lojaNome.includes('fba'); // Amazon FBA = entregue pela Amazon → ignorar
        if (!filam.length) st.semFilamento++;
        else if (cliente.includes('*')) st.mascarados++; // Shopee não confirmado
        else if (fba) st.fba++;
        else {
          st.incluidos++;
          pedidos.push({
            conta: l.conta.id, contaNome: l.conta.nome, id: o.id, numero: String(o.numero || o.id),
            numeroLoja: String(o.numeroLoja || ''), cliente,
            situacaoId: o.situacao && o.situacao.id, data: o.data || '', itens, filam,
          });
        }
      } catch {}
      feito++; if (feito % 4 === 0 || feito === total) tick();
    }
    return { id: l.conta.id, nome: l.conta.nome, connected: l.connected, erro: l.erro, pedidos, stats: st };
  }));
  const catIndex = await buildCatalogo();
  return { resultados, catIndex };
}

// Monta aplicando as conclusões, e limpa conclusões de pedidos que já saíram do Bling.
async function montarComConcluidos(resultados, catIndex) {
  await loadCustom();
  const concl = await readConcluidos();
  const presentes = new Set();
  for (const r of resultados) for (const p of r.pedidos) presentes.add(oKey(p.conta, p.id));
  let mudou = false;
  for (const k of [...concl.orders]) if (!presentes.has(k)) { concl.orders.delete(k); mudou = true; }
  for (const k of [...concl.parts]) { if (!presentes.has(k.split('::')[0])) { concl.parts.delete(k); mudou = true; } }
  if (mudou) await writeConcluidos(concl);
  return montar(resultados, catIndex, concl);
}

async function remontarDoCache() {
  if (!_cache.resultados) return { ready: false };
  const data = await montarComConcluidos(_cache.resultados, _cache.catIndex);
  _cache.data = data;
  return { ready: true, data };
}

// Concluir: por 'pedido' (pedido inteiro) ou por 'cor' (aquela cor nos pedidos indicados).
export async function concluir(payload = {}) {
  const concl = await readConcluidos();
  if (payload.tipo === 'pedido') concl.orders.add(oKey(payload.conta, payload.id));
  else if (payload.tipo === 'cor') for (const p of (payload.pedidos || [])) concl.parts.add(pKey(p.conta, p.id, payload.key));
  await writeConcluidos(concl);
  return remontarDoCache();
}
export async function desfazerConclusao(payload = {}) {
  const concl = await readConcluidos();
  if (payload.tipo === 'pedido') concl.orders.delete(oKey(payload.conta, payload.id));
  else if (payload.tipo === 'cor') for (const p of (payload.pedidos || [])) concl.parts.delete(pKey(p.conta, p.id, payload.key));
  await writeConcluidos(concl);
  return remontarDoCache();
}

// ---- Cores personalizadas ----
export async function listCoresCustom() { return readCoresCustom(); }
export async function addCorCustom(nome) {
  nome = String(nome || '').trim();
  if (!nome) throw new Error('Informe o nome da cor.');
  const list = await readCoresCustom();
  if (!list.some((x) => norm(x) === norm(nome))) list.push(nome);
  await writeCoresCustom(list);
  const r = await remontarDoCache();
  return { cores: list, ...r };
}
export async function removerCorCustom(nome) {
  const list = (await readCoresCustom()).filter((x) => norm(x) !== norm(String(nome || '')));
  await writeCoresCustom(list);
  const r = await remontarDoCache();
  return { cores: list, ...r };
}

// ---- Situações (ids) por conta — para descobrir o "Atendido" em cada Bling ----
async function listSituacoesConta(get) {
  const nomes = {};
  try {
    const mods = await get('/situacoes/modulos');
    for (const m of ((mods && mods.data) || [])) {
      const j = await get('/situacoes/modulos/' + m.id);
      for (const s of ((j && j.data) || [])) nomes[String(s.id)] = s.nome || s.descricao || ('Status #' + s.id);
    }
  } catch {}
  const counts = {};
  try {
    const fmt = (d) => d.toISOString().split('T')[0];
    const hoje = new Date();
    const ini = new Date(hoje); ini.setDate(hoje.getDate() - 20);
    const amanha = new Date(hoje); amanha.setDate(hoje.getDate() + 1);
    for (let pagina = 1; pagina <= 5; pagina++) {
      const p = new URLSearchParams({ dataInicial: fmt(ini), dataFinal: fmt(amanha), pagina: String(pagina), limite: '100' });
      const j = await get('/pedidos/vendas?' + p.toString());
      const rows = (j && j.data) || [];
      if (!rows.length) break;
      for (const o of rows) { const id = o.situacao && o.situacao.id; if (id != null) counts[String(id)] = (counts[String(id)] || 0) + 1; }
      if (rows.length < 100) break;
    }
  } catch {}
  const ids = new Set([...Object.keys(nomes), ...Object.keys(counts)]);
  return [...ids].map((id) => ({ id: Number(id), nome: nomes[id] || ('Status #' + id), recentes: counts[id] || 0 }))
    .sort((a, b) => b.recentes - a.recentes);
}

// ---- Atendidas (status 9) para reimpressão: busca leve, só a lista ----
let _atendCache = { at: 0, dias: 0, data: null };
async function listarAtendidasConta(conta, dias) {
  const fmt = (d) => d.toISOString().split('T')[0];
  const hoje = new Date();
  const ini = new Date(hoje); ini.setDate(hoje.getDate() - dias);
  const amanha = new Date(hoje); amanha.setDate(hoje.getDate() + 1);
  const out = [];
  for (let pagina = 1; pagina <= 10; pagina++) {
    const p = new URLSearchParams({ dataInicial: fmt(ini), dataFinal: fmt(amanha), pagina: String(pagina), limite: '100' });
    p.append('idsSituacoes[]', '9'); // Atendido
    const r = await conta.raw('/pedidos/vendas?' + p.toString());
    if (!r.ok) break;
    const rows = r.data && Array.isArray(r.data.data) ? r.data.data : [];
    if (!rows.length) break;
    for (const o of rows) out.push({
      conta: conta.id, contaNome: conta.nome, id: o.id, numero: String(o.numero || o.id),
      numeroLoja: String(o.numeroLoja || ''), cliente: (o.contato && o.contato.nome) || '',
      data: o.data || '', situacaoId: o.situacao && o.situacao.id,
    });
    if (rows.length < 100) break;
  }
  return out;
}
export async function getAtendidas({ force = false, dias = 15 } = {}) {
  if (!force && _atendCache.data && _atendCache.dias === dias && Date.now() - _atendCache.at < 180000) return _atendCache.data;
  const listas = await Promise.all(CONTAS.map(async (c) => {
    let conn = false; try { conn = await c.connected(); } catch {}
    return { conta: c, connected: conn, rows: conn ? await listarAtendidasConta(c, dias).catch(() => []) : [] };
  }));
  const atendidas = listas.flatMap((l) => l.rows)
    .sort((a, b) => String(b.data).localeCompare(String(a.data)) || String(b.numero).localeCompare(String(a.numero)));
  const data = {
    atendidas, dias,
    contas: listas.map((l) => ({ id: l.conta.id, nome: l.conta.nome, connected: l.connected, pedidos: l.rows.length })),
  };
  _atendCache = { at: Date.now(), dias, data };
  return data;
}

export async function situacoesTodasContas() {
  const contas = await Promise.all(CONTAS.map(async (c) => {
    let connected = false; try { connected = await c.connected(); } catch {}
    return { id: c.id, nome: c.nome, connected, situacoes: connected ? await listSituacoesConta(c.get) : [] };
  }));
  return { contas };
}

// Inicia (ou reaproveita) a busca. Se o cache está fresco, devolve na hora.
export function iniciarLogistica({ force = false } = {}) {
  if (force) { _cache = { at: 0, data: null }; }
  if (!force && _cache.data && Date.now() - _cache.at < CACHE_TTL) return { ready: true, data: _cache.data };
  if (_job && _job.status === 'running') return { ready: false, jobId: _job.id, progress: { feito: _job.feito, total: _job.total } };
  const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
  _job = { id, status: 'running', feito: 0, total: 0, data: null, error: null, at: Date.now() };
  (async () => {
    try {
      const prazo = new Promise((_, rej) => setTimeout(() => rej(new Error('A busca demorou demais (timeout). Tente Atualizar.')), 180000));
      const { resultados, catIndex } = await Promise.race([
        computar(({ feito, total }) => { if (_job && _job.id === id) { _job.feito = feito; _job.total = total; } }),
        prazo,
      ]);
      const data = await montarComConcluidos(resultados, catIndex);
      _cache = { at: Date.now(), data, resultados, catIndex };
      if (_job && _job.id === id) { _job.status = 'done'; _job.data = data; }
    } catch (e) { if (_job && _job.id === id) { _job.status = 'error'; _job.error = String(e.message || e); } }
  })();
  return { ready: false, jobId: id, progress: { feito: 0, total: 0 } };
}

export function statusLogistica(jobId) {
  if (_job && _job.id === jobId) {
    if (_job.status === 'running') return { status: 'running', progress: { feito: _job.feito, total: _job.total } };
    if (_job.status === 'done') return { status: 'done', data: _job.data, progress: { feito: _job.feito, total: _job.total } };
    return { status: 'error', error: _job.error || 'Falha na busca' };
  }
  // job desconhecido (ex.: servidor reiniciou): se há cache fresco, entrega
  if (_cache.data && Date.now() - _cache.at < CACHE_TTL) return { status: 'done', data: _cache.data, progress: { feito: 1, total: 1 } };
  return { status: 'error', error: 'Busca expirou. Clique em Atualizar.' };
}
