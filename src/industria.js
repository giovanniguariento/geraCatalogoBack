// Módulo Indústria de Filamentos: cores (mínimo + receita), fila de produção
// (saldo do Bling Indústria vs mínimo + prioridade do comercial) e ordens de produção.
import { pool } from './db.js';
import { readSaldos, lancarEntrada, status as blingIndStatus } from './blingIndustria.js';

export const CAPACIDADE_PADRAO = 20; // kg/h

export async function initIndustria() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ind_cores (
      id           SERIAL PRIMARY KEY,
      nome         TEXT NOT NULL,
      hex          TEXT NOT NULL DEFAULT '#888780',
      produto_id   BIGINT,
      sku          TEXT NOT NULL DEFAULT '',
      minimo       NUMERIC(12,3) NOT NULL DEFAULT 0,
      receita      JSONB NOT NULL DEFAULT '[]'::jsonb,
      prioridade   TEXT NOT NULL DEFAULT 'normal',
      prio_obs     TEXT NOT NULL DEFAULT '',
      criado_em    TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ind_producoes (
      id           SERIAL PRIMARY KEY,
      cor_id       INTEGER REFERENCES ind_cores(id) ON DELETE SET NULL,
      cor_nome     TEXT NOT NULL DEFAULT '',
      planejado    NUMERIC(12,3) NOT NULL DEFAULT 0,
      produzido    NUMERIC(12,3),
      status       TEXT NOT NULL DEFAULT 'em_producao',
      inicio       TIMESTAMPTZ NOT NULL DEFAULT now(),
      fim          TIMESTAMPTZ,
      operador     TEXT NOT NULL DEFAULT ''
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ind_prod ON ind_producoes(status, inicio DESC);`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ind_notas (
      id         SERIAL PRIMARY KEY,
      cor_id     INTEGER NOT NULL REFERENCES ind_cores(id) ON DELETE CASCADE,
      prioridade TEXT NOT NULL DEFAULT 'normal',
      texto      TEXT NOT NULL DEFAULT '',
      autor      TEXT NOT NULL DEFAULT '',
      resolvida  BOOLEAN NOT NULL DEFAULT false,
      data       TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_ind_notas ON ind_notas(cor_id, data DESC);`);
}

const num = (v) => { const n = Number(String(v == null ? '' : v).replace(',', '.')); return isNaN(n) ? 0 : n; };
const round3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;

async function getCapacidade() {
  const r = await pool.query(`SELECT value FROM app_config WHERE key='ind_capacidade'`);
  const v = r.rowCount ? Number(r.rows[0].value) : NaN;
  return v > 0 ? v : CAPACIDADE_PADRAO;
}
export async function setCapacidade(v) {
  const n = num(v) > 0 ? num(v) : CAPACIDADE_PADRAO;
  await pool.query(`INSERT INTO app_config (key,value) VALUES ('ind_capacidade',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [String(n)]);
  return n;
}

function mapCor(r) {
  return {
    id: r.id, nome: r.nome, hex: r.hex, produtoId: r.produto_id ? Number(r.produto_id) : null,
    sku: r.sku || '', minimo: Number(r.minimo), receita: r.receita || [],
    prioridade: r.prioridade || 'normal', prioObs: r.prio_obs || '',
  };
}

// ---------- Cores (CRUD) ----------
export async function listCores() {
  const q = await pool.query('SELECT * FROM ind_cores ORDER BY nome ASC');
  return q.rows.map(mapCor);
}
export async function criarCor(d) {
  const nome = String(d.nome || '').trim();
  if (!nome) throw new Error('Informe o nome da cor.');
  const q = await pool.query(
    `INSERT INTO ind_cores (nome, hex, produto_id, sku, minimo, receita) VALUES ($1,$2,$3,$4,$5,$6::jsonb) RETURNING *`,
    [nome, d.hex || '#888780', d.produtoId || null, String(d.sku || ''), round3(num(d.minimo)), JSON.stringify(Array.isArray(d.receita) ? d.receita : [])]
  );
  return mapCor(q.rows[0]);
}
export async function editarCor(id, d) {
  const atual = await pool.query('SELECT * FROM ind_cores WHERE id=$1', [id]);
  if (!atual.rowCount) throw new Error('Cor não encontrada.');
  const a = atual.rows[0];
  const q = await pool.query(
    `UPDATE ind_cores SET nome=$1, hex=$2, produto_id=$3, sku=$4, minimo=$5, receita=$6::jsonb WHERE id=$7 RETURNING *`,
    [d.nome != null ? String(d.nome).trim() || a.nome : a.nome, d.hex || a.hex,
     d.produtoId !== undefined ? (d.produtoId || null) : a.produto_id,
     d.sku != null ? String(d.sku) : a.sku,
     d.minimo != null ? round3(num(d.minimo)) : Number(a.minimo),
     JSON.stringify(Array.isArray(d.receita) ? d.receita : (a.receita || [])), id]
  );
  return mapCor(q.rows[0]);
}
export async function removerCor(id) { await pool.query('DELETE FROM ind_cores WHERE id=$1', [id]); return true; }

// Prioridade (comercial) — o comercial ENVIA uma nota (prioridade + texto). Cada envio
// fica no histórico e atualiza a prioridade atual da cor. Pode enviar várias.
function mapNota(r) {
  return { id: r.id, corId: Number(r.cor_id), prioridade: r.prioridade, texto: r.texto || '', autor: r.autor || '', resolvida: r.resolvida, data: r.data };
}
export async function enviarNota(corId, { prioridade, texto, autor }) {
  const c = await pool.query('SELECT id FROM ind_cores WHERE id=$1', [corId]);
  if (!c.rowCount) throw new Error('Cor não encontrada.');
  const p = ['alta', 'media', 'normal'].includes(prioridade) ? prioridade : 'normal';
  await pool.query('INSERT INTO ind_notas (cor_id, prioridade, texto, autor) VALUES ($1,$2,$3,$4)', [corId, p, String(texto || ''), String(autor || '')]);
  await pool.query('UPDATE ind_cores SET prioridade=$1, prio_obs=$2 WHERE id=$3', [p, String(texto || ''), corId]);
  return listNotas(corId);
}
export async function listNotas(corId) {
  const q = await pool.query('SELECT * FROM ind_notas WHERE cor_id=$1 ORDER BY data DESC, id DESC LIMIT 50', [corId]);
  return q.rows.map(mapNota);
}
// Todas as notas não resolvidas, agrupadas por cor (pro painel e pra fila).
export async function notasAtivas() {
  const q = await pool.query('SELECT * FROM ind_notas WHERE resolvida=false ORDER BY data DESC, id DESC');
  const porCor = {};
  for (const r of q.rows) { const n = mapNota(r); (porCor[n.corId] = porCor[n.corId] || []).push(n); }
  return porCor;
}
export async function resolverNota(notaId) {
  const n = await pool.query('UPDATE ind_notas SET resolvida=true WHERE id=$1 RETURNING cor_id', [notaId]);
  if (!n.rowCount) throw new Error('Nota não encontrada.');
  const corId = Number(n.rows[0].cor_id);
  // se não sobrou nota ativa, a cor volta a prioridade normal
  const rest = await pool.query('SELECT prioridade, texto FROM ind_notas WHERE cor_id=$1 AND resolvida=false ORDER BY data DESC LIMIT 1', [corId]);
  if (rest.rowCount) await pool.query('UPDATE ind_cores SET prioridade=$1, prio_obs=$2 WHERE id=$3', [rest.rows[0].prioridade, rest.rows[0].texto, corId]);
  else await pool.query(`UPDATE ind_cores SET prioridade='normal', prio_obs='' WHERE id=$1`, [corId]);
  return listNotas(corId);
}

// ---------- Fila de produção ----------
// Lê saldo real do Bling Indústria, compara com o mínimo de cada cor, calcula urgência.
function fmtTempo(horas) {
  const minTot = Math.round(horas * 60);
  const h = Math.floor(minTot / 60), m = minTot % 60;
  if (h <= 0) return `~${m}min`;
  return `~${h}h${String(m).padStart(2, '0')}`;
}

export async function getFila() {
  const cores = await listCores();
  const comProduto = cores.filter((c) => c.produtoId);
  const { map, status } = await readSaldos(comProduto.map((c) => c.produtoId));
  const cap = await getCapacidade();
  const emProd = await pool.query(`SELECT cor_id FROM ind_producoes WHERE status='em_producao'`);
  const produzindo = new Set(emProd.rows.map((r) => Number(r.cor_id)));

  const nivelPrio = { alta: 3, media: 2, normal: 1 };
  const notas = await notasAtivas();
  const itens = cores.map((c) => {
    const saldo = c.produtoId && (c.produtoId in map) ? map[c.produtoId] : null;
    const min = Number(c.minimo) || 0;
    const temSaldo = saldo != null;
    const abaixo = temSaldo && min > 0 ? saldo <= min : false;
    const ratio = min > 0 && temSaldo ? Math.max(0, saldo / min) : 1; // 0 = zerado, 1 = no mínimo
    // nível automático pelo quão perto de zero
    let nivelAuto = 'ok';
    if (abaixo) nivelAuto = saldo <= 0 ? 'critico' : (ratio <= 0.4 ? 'alta' : (ratio <= 0.75 ? 'media' : 'limite'));
    // prioridade do comercial pode forçar entrar/subir
    const forcadoComercial = c.prioridade === 'alta' || c.prioridade === 'media';
    const naFila = (abaixo || forcadoComercial) && !produzindo.has(c.id);
    const produzir = abaixo ? round3(Math.max(0, min - saldo)) : (forcadoComercial ? round3(min) : 0);
    const horas = cap > 0 ? produzir / cap : 0;
    // score de ordenação: zerado > prioridade comercial alta > quão abaixo
    const score = (saldo <= 0 && temSaldo ? 1000 : 0)
      + nivelPrio[c.prioridade] * 100
      + (abaixo ? (1 - ratio) * 50 : -100);
    return {
      id: c.id, nome: c.nome, hex: c.hex, sku: c.sku, produtoId: c.produtoId,
      saldo, minimo: min, temSaldo, naFila, emProducao: produzindo.has(c.id),
      nivelAuto, prioridade: c.prioridade, prioObs: c.prioObs, notas: notas[c.id] || [],
      produzir, horas, tempo: fmtTempo(horas), ratioPct: Math.round(Math.min(1, ratio) * 100),
      temReceita: Array.isArray(c.receita) && c.receita.length > 0,
      score,
    };
  });

  const fila = itens.filter((i) => i.naFila).sort((a, b) => b.score - a.score);
  const ok = itens.filter((i) => !i.naFila && !i.emProducao);
  const totalKg = round3(fila.reduce((s, i) => s + i.produzir, 0));
  const totalHoras = cap > 0 ? totalKg / cap : 0;

  // produções em andamento (com dados da cor)
  const prodAtivas = await pool.query(`SELECT * FROM ind_producoes WHERE status='em_producao' ORDER BY inicio ASC`);

  return {
    fila, ok, emProducao: prodAtivas.rows.map(mapProd),
    capacidade: cap, totalKg, totalTempo: fmtTempo(totalHoras),
    saldoStatus: status,
    bling: await blingIndStatus(),
  };
}

function mapProd(r) {
  return { id: r.id, corId: r.cor_id ? Number(r.cor_id) : null, corNome: r.cor_nome, planejado: Number(r.planejado), produzido: r.produzido != null ? Number(r.produzido) : null, status: r.status, inicio: r.inicio, fim: r.fim };
}

// ---------- Ordens de produção ----------
export async function iniciarProducao(corId, { quantidade, operador }) {
  const c = await pool.query('SELECT * FROM ind_cores WHERE id=$1', [corId]);
  if (!c.rowCount) throw new Error('Cor não encontrada.');
  const qtd = round3(num(quantidade));
  if (!(qtd > 0)) throw new Error('Informe quanto vai produzir.');
  await pool.query(
    `INSERT INTO ind_producoes (cor_id, cor_nome, planejado, status, operador) VALUES ($1,$2,$3,'em_producao',$4)`,
    [corId, c.rows[0].nome, qtd, String(operador || '')]
  );
  return getFila();
}

export async function finalizarProducao(prodId, { produzido }) {
  const p = await pool.query(`SELECT * FROM ind_producoes WHERE id=$1 AND status='em_producao'`, [prodId]);
  if (!p.rowCount) throw new Error('Produção não encontrada ou já finalizada.');
  const prod = p.rows[0];
  const total = round3(num(produzido));
  if (!(total > 0)) throw new Error('Informe o total produzido.');

  // lança a entrada no Bling Indústria (sobe o estoque da cor)
  const cor = prod.cor_id ? (await pool.query('SELECT * FROM ind_cores WHERE id=$1', [prod.cor_id])).rows[0] : null;
  let lancado = false, lancamentoErro = '';
  if (cor && cor.produto_id) {
    try { await lancarEntrada({ produtoId: Number(cor.produto_id), quantidade: total, obs: `Produção ${prod.cor_nome}` }); lancado = true; }
    catch (e) { lancamentoErro = e.message || String(e); }
  } else {
    lancamentoErro = 'Cor sem produto vinculado no Bling — estoque não atualizado.';
  }

  await pool.query(`UPDATE ind_producoes SET produzido=$1, status='concluida', fim=now() WHERE id=$2`, [total, prodId]);
  const fila = await getFila();
  return { fila, lancado, lancamentoErro, total };
}

export async function cancelarProducao(prodId) {
  await pool.query(`UPDATE ind_producoes SET status='cancelada', fim=now() WHERE id=$1 AND status='em_producao'`, [prodId]);
  return getFila();
}

export async function historicoProducao(limite = 50) {
  const q = await pool.query(`SELECT * FROM ind_producoes WHERE status<>'em_producao' ORDER BY fim DESC NULLS LAST, id DESC LIMIT $1`, [limite]);
  return q.rows.map(mapProd);
}
