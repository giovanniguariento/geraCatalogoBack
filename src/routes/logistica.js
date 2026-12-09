import { Router } from 'express';
import { iniciarLogistica, statusLogistica, concluir, desfazerConclusao, listCoresCustom, addCorCustom, removerCorCustom, situacoesTodasContas, getAtendidas } from '../logisticaFilamentos.js';
import { getPedidoCompleto, gerarFolhaPedidoPdf, gerarEtiquetaRetiradaPdf, getNotaLink, getNotaData, gerarNotaSimplificadaPdf, getDanfeEtiqueta, mergePdfs, diagnosticoPedido } from '../expedicao.js';

// Nota 10x15: DANFE etiqueta simplificada (do XML autorizado); se o XML falhar, cai na versão simples.
async function notaPdf(conta, id, ped) {
  const danfe = await getDanfeEtiqueta(conta, id).catch(() => null);
  if (danfe) return danfe;
  const nota = await getNotaData(conta, id).catch(() => null);
  return nota ? gerarNotaSimplificadaPdf(ped, nota) : null;
}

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

// Atendidas (status 9) para reimpressão
logisticaRouter.get('/atendidas', async (req, res) => {
  try {
    const dias = Math.min(90, Math.max(1, parseInt(req.query.dias, 10) || 15));
    res.json(await getAtendidas({ force: String(req.query.force || '') === '1', dias }));
  } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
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
    let buf;
    if (tipo === 'folha') buf = await gerarFolhaPedidoPdf(ped);
    else if (tipo === 'etiqueta') buf = await gerarEtiquetaRetiradaPdf(ped);
    else if (tipo === 'nota') {
      buf = await notaPdf(conta, id, ped);
      if (!buf) return res.status(404).json({ error: 'Nota fiscal não localizada para este pedido.' });
    } else { // ambos: (DANFE etiqueta se tem nota, senão folha) + etiqueta(s)
      const nota = ped.temNota ? await notaPdf(conta, id, ped) : null;
      const primeira = nota || await gerarFolhaPedidoPdf(ped);
      buf = await mergePdfs([primeira, await gerarEtiquetaRetiradaPdf(ped)]);
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${tipo}-${ped.numero}.pdf"`);
    res.send(buf);
  } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

// Link do DANFE (o Bling serve como página HTML que imprime bem) — o front abre numa aba.
logisticaRouter.get('/expedicao/nota-link', async (req, res) => {
  try {
    const conta = String(req.query.conta || ''); const id = String(req.query.id || '');
    if (!conta || !id) return res.status(400).json({ error: 'Informe conta e id.' });
    res.json(await getNotaLink(conta, id));
  } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

// Diagnóstico: mostra como o Bling devolve a nota do pedido (p/ cravar os campos).
logisticaRouter.get('/expedicao/diag', async (req, res) => {
  try {
    const conta = String(req.query.conta || ''); const id = String(req.query.id || '');
    if (!conta || !id) return res.status(400).json({ error: 'Informe conta e id.' });
    res.json(await diagnosticoPedido(conta, id));
  } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
