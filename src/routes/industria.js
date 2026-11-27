import { Router } from 'express';
import {
  listCores, criarCor, editarCor, removerCor,
  enviarNota, listNotas, resolverNota,
  getFila, iniciarProducao, finalizarProducao, cancelarProducao,
  historicoProducao, setCapacidade,
} from '../industria.js';
import {
  industriaConfigured, status as indStatus, isConnected,
  buildAuthUrl, checkState, exchangeCode, rememberReturnUrl, resolveReturnUrl,
  searchProdutos, listDepositos, getDefaultDepositoId, setDepositoId,
} from '../blingIndustria.js';

// ---------- Rotas de dados (sob /api, exigem login/permissão) ----------
export const industriaRouter = Router();

industriaRouter.get('/status', async (_req, res) => {
  try { res.json(await indStatus()); } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
industriaRouter.get('/fila', async (_req, res) => {
  try { res.json(await getFila()); } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
industriaRouter.get('/cores', async (_req, res) => {
  try { res.json({ cores: await listCores() }); } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
industriaRouter.post('/cores', async (req, res) => {
  try { res.json({ cor: await criarCor(req.body || {}) }); } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
industriaRouter.put('/cores/:id', async (req, res) => {
  try { res.json({ cor: await editarCor(Number(req.params.id), req.body || {}) }); } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
industriaRouter.delete('/cores/:id', async (req, res) => {
  try { await removerCor(Number(req.params.id)); res.json({ ok: true }); } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
industriaRouter.get('/cores/:id/notas', async (req, res) => {
  try { res.json({ notas: await listNotas(Number(req.params.id)) }); } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
industriaRouter.post('/cores/:id/notas', async (req, res) => {
  try {
    const body = req.body || {};
    res.json({ notas: await enviarNota(Number(req.params.id), { ...body, autor: (req.user && (req.user.nome || req.user.email)) || '' }) });
  } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
industriaRouter.post('/notas/:notaId/resolver', async (req, res) => {
  try { res.json({ notas: await resolverNota(Number(req.params.notaId)) }); } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

industriaRouter.post('/producao/:corId/iniciar', async (req, res) => {
  try { res.json(await iniciarProducao(Number(req.params.corId), req.body || {})); } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
industriaRouter.post('/producao/:prodId/finalizar', async (req, res) => {
  try { res.json(await finalizarProducao(Number(req.params.prodId), req.body || {})); } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
industriaRouter.post('/producao/:prodId/cancelar', async (req, res) => {
  try { res.json(await cancelarProducao(Number(req.params.prodId))); } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
industriaRouter.get('/historico', async (_req, res) => {
  try { res.json({ historico: await historicoProducao() }); } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

industriaRouter.post('/config/capacidade', async (req, res) => {
  try { res.json({ capacidade: await setCapacidade((req.body || {}).capacidade) }); } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

// busca de produtos no Bling Indústria (pra vincular cor)
industriaRouter.get('/produtos', async (req, res) => {
  try {
    if (!(await isConnected())) return res.json({ connected: false, items: [] });
    res.json({ connected: true, items: await searchProdutos(req.query.q || '') });
  } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

industriaRouter.get('/depositos', async (_req, res) => {
  try { res.json({ depositos: await listDepositos(), atual: await getDefaultDepositoId() }); } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
industriaRouter.post('/deposito', async (req, res) => {
  try { res.json({ atual: await setDepositoId((req.body || {}).id) }); } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

// ---------- OAuth do 2º Bling (navegador, fora de /api) ----------
function htmlPage(title, body) {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title><body style="font-family:system-ui,sans-serif;background:#f4f7fb;color:#0e1a2b;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">
  <div style="background:#fff;border:1px solid #dde6f0;border-radius:16px;padding:32px 36px;max-width:440px;box-shadow:0 12px 32px rgba(16,30,55,.1);text-align:center">${body}</div></body>`;
}
const withParam = (url, k, v) => url + (url.includes('?') ? '&' : '?') + k + '=' + encodeURIComponent(v);

export const industriaOauthRouter = Router();

industriaOauthRouter.get('/connect', async (req, res) => {
  if (!industriaConfigured()) {
    return res.status(200).send(htmlPage('Bling Indústria não configurado',
      `<h2 style="margin:0 0 10px">Bling Indústria ainda não configurado</h2>
       <p style="color:#5a6b81;line-height:1.5">Defina <b>BLING_IND_CLIENT_ID</b> e <b>BLING_IND_CLIENT_SECRET</b> nas variáveis do serviço e tente novamente.</p>`));
  }
  try { await rememberReturnUrl(req.query.return); res.redirect(await buildAuthUrl()); }
  catch (e) { res.status(500).send(htmlPage('Erro', `<p>${e.message}</p>`)); }
});

industriaOauthRouter.get('/callback', async (req, res) => {
  const { code, state } = req.query;
  const target = await resolveReturnUrl();
  const fail = (msg) => {
    console.error('[bling-ind] callback falhou:', msg);
    return res.status(400).send(htmlPage('Erro ao conectar',
      `<h2 style="margin:0 0 10px">Não foi possível conectar ao Bling Indústria</h2>
       <p style="color:#5a6b81;line-height:1.5;word-break:break-word">${String(msg).replace(/</g, '&lt;')}</p>
       ${target ? `<p style="margin-top:18px"><a href="${target}" style="color:#2358e6">← Voltar ao painel</a></p>` : ''}`));
  };
  if (!code) return fail('Nenhum código recebido do Bling.');
  if (!(await checkState(state))) return fail('State inválido. Tente conectar novamente.');
  try {
    await exchangeCode(String(code));
    if (target) return res.redirect(withParam(target, 'blingind', 'connected'));
    res.send(htmlPage('Conectado!', `<div style="font-size:40px">✅</div><h2>Bling Indústria conectado</h2>`));
  } catch (e) { fail(e.message); }
});
