// Expedição: gera os documentos que nós mesmos produzimos (folha do pedido e
// etiqueta de retirada), com o logo da loja. DANFE e etiqueta de marketplace (que
// vêm do Bling) entram numa 2ª fase.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { blingGet as lojaGet } from './bling.js';
import { blingGet as indGet } from './blingIndustria.js';
import { blingGet as lggGet } from './blingLgg.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MM = 2.834645669;
const GETS = { boreal: lojaGet, cactus: indGet, lgg: lggGet };
const LOGO_FILE = { boreal: 'boreal.png', cactus: 'cactus.png', lgg: 'lgg.png' };
const LOGO_NOME = { boreal: 'Boreal', cactus: 'Cactus', lgg: 'LGG' };

function loadLogo(conta) {
  try { return fs.readFileSync(path.join(__dirname, 'assets', 'logos', LOGO_FILE[conta] || 'boreal.png')); } catch { return null; }
}

function pick(...vals) { for (const v of vals) { const s = String(v == null ? '' : v).trim(); if (s) return s; } return ''; }

// Busca o pedido completo (itens, cliente, endereço de entrega, nº, se tem NF).
export async function getPedidoCompleto(conta, id) {
  const get = GETS[conta];
  if (!get) throw new Error('Conta inválida.');
  const j = await get('/pedidos/vendas/' + id);
  const o = (j && j.data) || {};
  const itens = (o.itens || []).map((it) => ({ nome: it.descricao || '', qtd: Number(it.quantidade) || 0 }));
  const contato = o.contato || {};
  const ce = contato.endereco || {};
  const et = (o.transporte && o.transporte.etiqueta) || {};
  const linha1 = pick(et.endereco, ce.endereco);
  const numero = pick(et.numero, ce.numero);
  const comp = pick(et.complemento, ce.complemento);
  const bairro = pick(et.bairro, ce.bairro);
  const municipio = pick(et.municipio, ce.municipio);
  const uf = pick(et.uf, ce.uf);
  const cep = pick(et.cep, ce.cep);
  const endereco = {
    linha: [linha1, numero && ('nº ' + numero), comp].filter(Boolean).join(', '),
    cidade: [bairro, [municipio, uf].filter(Boolean).join('/')].filter(Boolean).join(' · '),
    cep: cep ? ('CEP ' + cep) : '',
  };
  return {
    conta, numero: String(o.numero || id), numeroLoja: String(o.numeroLoja || ''),
    cliente: pick(et.nome, contato.nome), endereco, itens,
    temNota: !!(o.notaFiscal && (o.notaFiscal.id || o.notaFiscal.numero)),
    situacaoId: o.situacao && o.situacao.id,
  };
}

function ajustaFonte(font, texto, maxW, ini, min) {
  let s = ini;
  while (s > min && font.widthOfTextAtSize(texto, s) > maxW) s -= 1;
  return s;
}
async function embedLogo(doc, conta) {
  const buf = loadLogo(conta);
  if (!buf) return null;
  try { return await doc.embedPng(buf); } catch { return null; }
}
function drawLogo(page, img, x, y, maxH) {
  if (!img) return 0;
  const scale = maxH / img.height;
  const w = img.width * scale;
  page.drawImage(img, { x, y: y - maxH, width: w, height: maxH });
  return w;
}

// Folha do pedido (A5 retrato): logo, nº, cliente, itens.
export async function gerarFolhaPedidoPdf(ped) {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = await embedLogo(doc, ped.conta);
  const W = 148 * MM, H = 210 * MM, m = 14 * MM;
  const page = doc.addPage([W, H]);
  let y = H - m;
  drawLogo(page, logo, m, y, 16 * MM);
  const nTxt = '#' + ped.numero;
  const nS = 22;
  page.drawText(nTxt, { x: W - m - bold.widthOfTextAtSize(nTxt, nS), y: y - 16, size: nS, font: bold });
  const sub = LOGO_NOME[ped.conta] || '';
  page.drawText(sub, { x: W - m - reg.widthOfTextAtSize(sub, 10), y: y - 30, size: 10, font: reg, color: rgb(0.35, 0.4, 0.48) });
  y -= 22 * MM;
  page.drawLine({ start: { x: m, y }, end: { x: W - m, y }, thickness: 1.2, color: rgb(0.05, 0.1, 0.17) });
  y -= 22;
  page.drawText('Cliente', { x: m, y, size: 9, font: reg, color: rgb(0.35, 0.4, 0.48) }); y -= 16;
  page.drawText(ped.cliente || '—', { x: m, y, size: 15, font: bold }); y -= 26;
  page.drawText('ITEM', { x: m, y, size: 9, font: bold, color: rgb(0.35, 0.4, 0.48) });
  page.drawText('QTD', { x: W - m - 30, y, size: 9, font: bold, color: rgb(0.35, 0.4, 0.48) });
  y -= 6; page.drawLine({ start: { x: m, y }, end: { x: W - m, y }, thickness: 0.6, color: rgb(0.84, 0.87, 0.92) }); y -= 16;
  let totalItens = 0;
  for (const it of ped.itens) {
    totalItens += it.qtd;
    const nome = it.nome || '—';
    const maxW = W - 2 * m - 40;
    const fs2 = ajustaFonte(reg, nome, maxW, 12, 8);
    page.drawText(nome, { x: m, y, size: fs2, font: reg });
    page.drawText('x' + it.qtd, { x: W - m - bold.widthOfTextAtSize('x' + it.qtd, 12), y, size: 12, font: bold });
    y -= 10; page.drawLine({ start: { x: m, y }, end: { x: W - m, y }, thickness: 0.4, color: rgb(0.93, 0.95, 0.97) }); y -= 14;
    if (y < m + 40) break;
  }
  y -= 6; page.drawLine({ start: { x: m, y }, end: { x: W - m, y }, thickness: 1.2, color: rgb(0.05, 0.1, 0.17) }); y -= 18;
  page.drawText('Total de itens', { x: m, y, size: 12, font: bold });
  page.drawText(String(totalItens), { x: W - m - bold.widthOfTextAtSize(String(totalItens), 12), y, size: 12, font: bold });
  const foot = 'Pedido #' + ped.numero + ' · Boreal3DShop';
  page.drawText(foot, { x: (W - reg.widthOfTextAtSize(foot, 9)) / 2, y: m, size: 9, font: reg, color: rgb(0.58, 0.64, 0.72) });
  return Buffer.from(await doc.save());
}

// As duas juntas num PDF só (folha do pedido + etiqueta de retirada).
export async function gerarAmbosPdf(ped) {
  const out = await PDFDocument.create();
  for (const buf of [await gerarFolhaPedidoPdf(ped), await gerarEtiquetaRetiradaPdf(ped)]) {
    const src = await PDFDocument.load(buf);
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach((p) => out.addPage(p));
  }
  return Buffer.from(await out.save());
}

// Etiqueta de retirada (10x15): logo, RETIRADA, nº grande, nome, endereço.
export async function gerarEtiquetaRetiradaPdf(ped) {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = await embedLogo(doc, ped.conta);
  const W = 100 * MM, H = 150 * MM, m = 8 * MM;
  const page = doc.addPage([W, H]);
  let y = H - m;
  drawLogo(page, logo, m, y, 13 * MM);
  const tag = 'RETIRADA';
  const tS = 10, tW = bold.widthOfTextAtSize(tag, tS);
  page.drawRectangle({ x: W - m - tW - 16, y: y - 13 * MM + 2, width: tW + 16, height: 20, borderColor: rgb(0.05, 0.1, 0.17), borderWidth: 1.2, color: rgb(1, 1, 1) });
  page.drawText(tag, { x: W - m - tW - 8, y: y - 13 * MM + 8, size: tS, font: bold });
  y -= 13 * MM + 10;
  page.drawLine({ start: { x: m, y }, end: { x: W - m, y }, thickness: 0.8, dashArray: [3, 3], color: rgb(0.8, 0.85, 0.9) });
  y -= 30;
  page.drawText('PEDIDO', { x: m, y, size: 10, font: reg, color: rgb(0.35, 0.4, 0.48) }); y -= 42;
  page.drawText('#' + ped.numero, { x: m, y, size: 40, font: bold });
  y -= 40;
  page.drawLine({ start: { x: m, y }, end: { x: W - m, y }, thickness: 0.8, dashArray: [3, 3], color: rgb(0.8, 0.85, 0.9) });
  y -= 22;
  page.drawText('DESTINATÁRIO', { x: m, y, size: 9, font: reg, color: rgb(0.35, 0.4, 0.48) }); y -= 20;
  const nomeS = ajustaFonte(bold, ped.cliente || '—', W - 2 * m, 18, 11);
  page.drawText(ped.cliente || '—', { x: m, y, size: nomeS, font: bold }); y -= 20;
  const linhas = [ped.endereco.linha, ped.endereco.cidade, ped.endereco.cep].filter(Boolean);
  for (const ln of linhas) {
    const s = ajustaFonte(reg, ln, W - 2 * m, 12, 8);
    page.drawText(ln, { x: m, y, size: s, font: reg, color: rgb(0.25, 0.3, 0.38) }); y -= 16;
  }
  return Buffer.from(await doc.save());
}
