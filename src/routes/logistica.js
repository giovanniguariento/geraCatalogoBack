import { Router } from 'express';
import { getLogistica } from '../logisticaFilamentos.js';

export const logisticaRouter = Router();

logisticaRouter.get('/', async (req, res) => {
  try {
    const force = String(req.query.force || '') === '1';
    res.json(await getLogistica({ force }));
  } catch (e) { res.status(400).json({ error: String(e.message || e) }); }
});
