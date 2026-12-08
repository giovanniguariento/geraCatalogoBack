import { Router } from 'express';
import {
  lggConfigured, status as lggStatus, diagnostico,
  buildAuthUrl, checkState, exchangeCode, rememberReturnUrl, resolveReturnUrl,
} from '../blingLgg.js';

// ---------- Rota de dados (sob /api, exige login) ----------
export const lggRouter = Router();

lggRouter.get('/status', async (_req, res) => {
  try { res.json(await lggStatus()); } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});

// ---------- OAuth do 3º Bling (navegador, fora de /api) ----------
function htmlPage(title, body) {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title><body style="font-family:system-ui,sans-serif;background:#f4f7fb;color:#0e1a2b;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0">
  <div style="background:#fff;border:1px solid #dde6f0;border-radius:16px;padding:32px 36px;max-width:440px;box-shadow:0 12px 32px rgba(16,30,55,.1);text-align:center">${body}</div></body>`;
}
const withParam = (url, k, v) => url + (url.includes('?') ? '&' : '?') + k + '=' + encodeURIComponent(v);

export const lggOauthRouter = Router();

// Diagnóstico (abre no navegador): mostra por que a LGG não conecta.
lggOauthRouter.get('/debug', async (_req, res) => {
  try { res.type('application/json').send(JSON.stringify(await diagnostico(), null, 2)); }
  catch (e) { res.status(500).json({ error: String(e.message || e) }); }
});

lggOauthRouter.get('/connect', async (req, res) => {
  if (!lggConfigured()) {
    return res.status(200).send(htmlPage('Bling LGG não configurado',
      `<h2 style="margin:0 0 10px">Bling LGG ainda não configurado</h2>
       <p style="color:#5a6b81;line-height:1.5">Defina <b>BLING_LGG_CLIENT_ID</b> e <b>BLING_LGG_CLIENT_SECRET</b> nas variáveis do serviço e tente novamente.</p>`));
  }
  try { await rememberReturnUrl(req.query.return); res.redirect(await buildAuthUrl()); }
  catch (e) { res.status(500).send(htmlPage('Erro', `<p>${e.message}</p>`)); }
});

lggOauthRouter.get('/callback', async (req, res) => {
  const { code, state } = req.query;
  const target = await resolveReturnUrl();
  const fail = (msg) => {
    console.error('[bling-lgg] callback falhou:', msg);
    return res.status(400).send(htmlPage('Erro ao conectar',
      `<h2 style="margin:0 0 10px">Não foi possível conectar ao Bling LGG</h2>
       <p style="color:#5a6b81;line-height:1.5;word-break:break-word">${String(msg).replace(/</g, '&lt;')}</p>
       ${target ? `<p style="margin-top:18px"><a href="${target}" style="color:#2358e6">← Voltar ao painel</a></p>` : ''}`));
  };
  if (!code) return fail('Nenhum código recebido do Bling.');
  if (!(await checkState(state))) return fail('State inválido. Tente conectar novamente.');
  try {
    await exchangeCode(String(code));
    if (target) return res.redirect(withParam(target, 'blinglgg', 'connected'));
    res.send(htmlPage('Conectado!', `<div style="font-size:40px">✅</div><h2>Bling LGG conectado</h2>`));
  } catch (e) { fail(e.message); }
});
