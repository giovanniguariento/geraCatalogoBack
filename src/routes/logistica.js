import { Router } from 'express';
import { iniciarLogistica, statusLogistica, concluir, desfazerConclusao, listCoresCustom, addCorCustom, removerCorCustom, situacoesTodasContas } from '../logisticaFilamentos.js';
import { getPedidoCompleto, gerarFolhaPedidoPdf, gerarEtiquetaRetiradaPdf, gerarAmbosPdf } from '../expedicao.js';

export const logisticaRouter = Router();

// Dispara (ou reaproveita) a busca em segundo plano. Responde na hora.
logisticaRouter.get('/iniciar', (req, res) => {
  try {
    const force = String(req.query.force || '') === '1';
    res.json(iniciarLogistica({ force }));
  } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

// Progresso / resultado da busca.
logisticaRouter.get('/status', (req, res) => {
  try { res.json(statusLogistica(String(req.query.jobId || ''))); }
  catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

// Concluir (tirar da fila) uma cor ou um pedido; e desfazer.
logisticaRouter.post('/concluir', async (req, res) => {
  try { res.json(await concluir(req.body || {})); }
  catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
logisticaRouter.post('/desfazer', async (req, res) => {
  try { res.json(await desfazerConclusao(req.body || {})); }
  catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

// Cores personalizadas (cadastro do usuário)
logisticaRouter.get('/cores', async (_req, res) => {
  try { res.json({ cores: await listCoresCustom() }); }
  catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
logisticaRouter.post('/cores', async (req, res) => {
  try { res.json(await addCorCustom((req.body || {}).nome)); }
  catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
logisticaRouter.post('/cores/remover', async (req, res) => {
  try { res.json(await removerCorCustom((req.body || {}).nome)); }
  catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

// Situações (ids) de cada conta — para descobrir o "Atendido"
logisticaRouter.get('/situacoes', async (_req, res) => {
  try { res.json(await situacoesTodasContas()); }
  catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

// Expedição: gera folha do pedido ou etiqueta de retirada (PDF) com o logo da loja.
logisticaRouter.get('/expedicao/pdf', async (req, res) => {
  try {
    const conta = String(req.query.conta || '');
    const id = String(req.query.id || '');
    const tipo = String(req.query.tipo || 'etiqueta');
    if (!conta || !id) return res.status(400).json({ error: 'Informe conta e id.' });
    const ped = await getPedidoCompleto(conta, id);
    const buf = tipo === 'folha' ? await gerarFolhaPedidoPdf(ped)
      : tipo === 'ambos' ? await gerarAmbosPdf(ped)
        : await gerarEtiquetaRetiradaPdf(ped);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${tipo}-${ped.numero}.pdf"`);
    res.send(buf);
  } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
