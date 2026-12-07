// Logística de Filamentos: varre pedidos em aberto (15) e em andamento (6) das 3 contas
// (Boreal, Cactus, LGG), pega os itens com "filamento" no nome, extrai COR + TIPO do nome
// e monta duas visões: por cor (para separar o material) e por pedido (para separar 1 a 1).
import { blingGet as lojaGet, isConnected as lojaConn } from './bling.js';
import { blingGet as indGet, isConnected as indConn } from './blingIndustria.js';
import { blingGet as lggGet, isConnected as lggConn } from './blingLgg.js';

// Situações consideradas (ids do Bling): 15 = em aberto, 6 = em andamento.
const SITUACOES = (process.env.LOGISTICA_SITUACOES || '15,6').split(',').map((s) => s.trim()).filter(Boolean);

// Mapeamento conta -> rótulo. Se a loja/indústria estiverem trocadas, basta ajustar aqui.
const CONTAS = [
  { id: 'boreal', nome: 'Boreal', get: lojaGet, connected: lojaConn },
  { id: 'cactus', nome: 'Cactus', get: indGet, connected: indConn },
  { id: 'lgg', nome: 'LGG', get: lggGet, connected: lggConn },
];

const CACHE_TTL = Number(process.env.LOGISTICA_CACHE_MS) || (3 * 60 * 1000);
let _cache = { at: 0, data: null };

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const temFilamento = (nome) => norm(nome).includes('filamento');

// Dicionários (do mais específico para o mais genérico — casa o maior primeiro).
const MATERIAIS = [
  'PLA Silk', 'PLA Seda', 'PLA Matte', 'PLA Fosco', 'PLA Wood', 'PLA Madeira', 'PLA+', 'PLA Plus', 'PLA',
  'PETG', 'ABS', 'ASA', 'TPU', 'Nylon', 'PC', 'HIPS', 'PVA',
];
const CORES = [
  'Azul Marinho', 'Azul Bebe', 'Azul Ceu', 'Azul Royal', 'Verde Agua', 'Verde Limao', 'Verde Militar', 'Verde Bandeira',
  'Branco', 'Preto', 'Cinza', 'Grafite', 'Prata', 'Prateado', 'Dourado', 'Ouro', 'Cobre', 'Bronze',
  'Vermelho', 'Vinho', 'Azul', 'Verde', 'Amarelo', 'Laranja', 'Roxo', 'Lilas', 'Rosa', 'Pink', 'Magenta',
  'Marrom', 'Bege', 'Nude', 'Caramelo', 'Creme', 'Gelo', 'Natural', 'Transparente', 'Cristal',
  'Ciano', 'Turquesa', 'Coral', 'Fucsia',
];

function acharNoNome(lista, nome) {
  const n = ' ' + norm(nome).replace(/[^a-z0-9+]+/g, ' ') + ' ';
  for (const termo of lista) {
    const t = norm(termo).replace(/[^a-z0-9+]+/g, ' ');
    if (n.includes(' ' + t + ' ')) return termo; // casa palavra inteira
  }
  // fallback: PLA+ e afins podem grudar; tenta inclusão simples do maior termo
  for (const termo of lista) { if (norm(nome).includes(norm(termo))) return termo; }
  return null;
}

function parseCorTipo(nome) {
  const tipo = acharNoNome(MATERIAIS, nome);   // ex.: PLA Silk, PETG...
  const cor = acharNoNome(CORES, nome);        // ex.: Vermelho, Azul Marinho...
  return { tipo: tipo || '', cor: cor || '' };
}
function label(tipo, cor) {
  if (!cor) return 'Sem cor identificada';
  return [tipo, cor].filter(Boolean).join(' ');
}

async function itensPedido(get, id) {
  const j = await get('/pedidos/vendas/' + id);
  const raw = j && j.data && Array.isArray(j.data.itens) ? j.data.itens : [];
  return raw.map((it) => ({ nome: it.descricao || '', qtd: Number(it.quantidade) || 0, codigo: String(it.codigo || '').trim() }));
}

async function listarPedidos(get) {
  const out = [];
  for (let pagina = 1; pagina <= 50; pagina++) {
    const p = new URLSearchParams({ pagina: String(pagina), limite: '100' });
    for (const s of SITUACOES) p.append('idsSituacoes[]', String(s));
    const j = await get('/pedidos/vendas?' + p.toString());
    const arr = j && Array.isArray(j.data) ? j.data : [];
    if (!arr.length) break;
    out.push(...arr);
    if (arr.length < 100) break;
  }
  return out;
}

async function coletarConta(conta) {
  let connected = false;
  try { connected = await conta.connected(); } catch { connected = false; }
  if (!connected) return { id: conta.id, nome: conta.nome, connected: false, pedidos: [] };
  const pedidos = [];
  try {
    const lista = await listarPedidos(conta.get);
    for (const o of lista) {
      const itens = await itensPedido(conta.get, o.id);
      const filam = itens.filter((it) => temFilamento(it.nome));
      if (!filam.length) continue; // só pedidos que têm filamento
      pedidos.push({
        conta: conta.id, contaNome: conta.nome,
        id: o.id, numero: String(o.numero || o.id), numeroLoja: String(o.numeroLoja || ''),
        cliente: (o.contato && o.contato.nome) || '', situacaoId: o.situacao && o.situacao.id,
        data: o.data || '', itens, filam,
      });
    }
  } catch (e) { return { id: conta.id, nome: conta.nome, connected: true, erro: String(e.message || e), pedidos: [] }; }
  return { id: conta.id, nome: conta.nome, connected: true, pedidos };
}

function montar(resultados) {
  const todos = resultados.flatMap((r) => r.pedidos);

  // ---- por cor (cor + tipo) ----
  const buckets = new Map();
  for (const ped of todos) {
    const porBucket = new Map(); // mescla itens da mesma cor dentro do mesmo pedido
    for (const it of ped.filam) {
      const { tipo, cor } = parseCorTipo(it.nome);
      const key = cor ? (norm(tipo) + '|' + norm(cor)) : 'semcor';
      const cur = porBucket.get(key) || { key, tipo, cor, label: label(tipo, cor), qtd: 0 };
      cur.qtd += it.qtd; porBucket.set(key, cur);
    }
    for (const [key, info] of porBucket) {
      let b = buckets.get(key);
      if (!b) { b = { key, tipo: info.tipo, cor: info.cor, label: info.label, total: 0, contas: new Set(), pedidos: [] }; buckets.set(key, b); }
      b.total += info.qtd;
      b.contas.add(ped.conta);
      b.pedidos.push({ id: ped.id, numero: ped.numero, cliente: ped.cliente, conta: ped.conta, contaNome: ped.contaNome, situacaoId: ped.situacaoId, qtd: info.qtd });
    }
  }
  const cores = [...buckets.values()]
    .map((b) => ({ key: b.key, tipo: b.tipo, cor: b.cor, label: b.label, total: b.total, nPedidos: b.pedidos.length, contas: [...b.contas], pedidos: b.pedidos }))
    .sort((a, b) => {
      if (a.key === 'semcor') return 1; if (b.key === 'semcor') return -1; // "Sem cor" sempre por último
      return b.total - a.total || a.label.localeCompare(b.label);
    });

  // ---- por pedido ----
  const pedidos = todos
    .map((p) => ({
      id: p.id, numero: p.numero, numeroLoja: p.numeroLoja, cliente: p.cliente,
      conta: p.conta, contaNome: p.contaNome, situacaoId: p.situacaoId, data: p.data,
      rolos: p.filam.reduce((s, it) => s + it.qtd, 0),
      itens: p.itens.map((it) => ({ nome: it.nome, qtd: it.qtd, filamento: temFilamento(it.nome) })),
    }))
    .sort((a, b) => b.rolos - a.rolos || String(b.numero).localeCompare(String(a.numero)));

  const totalRolos = cores.reduce((s, c) => s + c.total, 0);
  return {
    contas: resultados.map((r) => ({ id: r.id, nome: r.nome, connected: r.connected, erro: r.erro || null, pedidos: r.pedidos.length })),
    resumo: { rolos: totalRolos, cores: cores.filter((c) => c.key !== 'semcor').length, pedidos: pedidos.length },
    cores, pedidos,
    situacoes: SITUACOES,
    geradoEm: new Date().toISOString(),
  };
}

export async function getLogistica({ force = false } = {}) {
  if (!force && _cache.data && Date.now() - _cache.at < CACHE_TTL) return _cache.data;
  const resultados = await Promise.all(CONTAS.map(coletarConta));
  const data = montar(resultados);
  _cache = { at: Date.now(), data };
  return data;
}
