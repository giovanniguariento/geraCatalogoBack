import { Router } from 'express';
import { iniciarLogistica, statusLogistica } from '../logisticaFilamentos.js';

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
