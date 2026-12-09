// Expedição: gera os documentos que nós mesmos produzimos (folha do pedido e
// etiqueta de retirada), com o logo da loja. DANFE e etiqueta de marketplace (que
// vêm do Bling) entram numa 2ª fase.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import bwipjs from 'bwip-js';
import { XMLParser } from 'fast-xml-parser';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { blingGet as lojaGet, blingGetRaw as lojaRaw } from './bling.js';
import { blingGet as indGet, blingGetRaw as indRaw } from './blingIndustria.js';
import { blingGet as lggGet, blingGetRaw as lggRaw } from './blingLgg.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MM = 2.834645669;
const GETS = { boreal: lojaGet, cactus: indGet, lgg: lggGet };
const RAWS = { boreal: lojaRaw, cactus: indRaw, lgg: lggRaw };
const LOGO_FILE = { boreal: 'boreal.png', cactus: 'cactus.png', lgg: 'lgg.png' };
const LOGO_NOME = { boreal: 'Boreal', cactus: 'Cactus', lgg: 'LGG' };

function loadLogo(conta) {
  try { return fs.readFileSync(path.join(__dirname, 'assets', 'logos', LOGO_FILE[conta] || 'boreal.png')); } catch { return null; }
}

function pick(...vals) { for (const v of vals) { const s = String(v == null ? '' : v).trim(); if (s) return s; } return ''; }
const temFilamento = (n) => String(n || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().includes('filamento');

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
  const notaId = acharNotaId(o);
  const rolos = itens.filter((it) => temFilamento(it.nome)).reduce((s, it) => s + it.qtd, 0);
  return {
    conta, numero: String(o.numero || id), numeroLoja: String(o.numeroLoja || ''),
    cliente: pick(et.nome, contato.nome), endereco, itens, rolos,
    notaId, temNota: !!notaId,
    situacaoId: o.situacao && o.situacao.id,
  };
}

// Tenta achar o id da nota fiscal no pedido, cobrindo várias formas que o Bling retorna.
function acharNotaId(o) {
  const cands = [
    o && o.notaFiscal && o.notaFiscal.id,
    o && o.nota && o.nota.id,
    o && o.notaFiscal && o.notaFiscal.idNotaFiscal,
    o && Array.isArray(o.notasFiscais) && o.notasFiscais[0] && o.notasFiscais[0].id,
    o && o.idNotaFiscal,
  ];
  for (const c of cands) { if (c) return c; }
  return null;
}

// Diagnóstico: devolve o cru do pedido + a nota encontrada (p/ cravar os campos).
export async function diagnosticoPedido(conta, id) {
  const get = GETS[conta];
  if (!get) throw new Error('Conta inválida.');
  const j = await get('/pedidos/vendas/' + id);
  const o = (j && j.data) || {};
  const notaId = acharNotaId(o);
  const raw = RAWS[conta];
  let nfeStatus = null; let nota = null;
  if (notaId && raw) {
    try { const r = await raw('/nfe/' + notaId); nfeStatus = r.status; nota = r.data || null; }
    catch (e) { nfeStatus = 'erro: ' + String(e.message || e); }
  }
  let amostra = null;
  if (nota) {
    amostra = { ...nota };
    delete amostra.xml;
    if (Array.isArray(amostra.itens)) amostra.itens = amostra.itens.slice(0, 2);
  }
  return {
    notaId_detectado: notaId,
    nfe_http_status: nfeStatus, // 200 ok · 401/403 = falta permissão NFe no app · 404 = não achou
    nota_chaves: nota ? Object.keys(nota) : null,
    nota_amostra: amostra, // estrutura (itens limitados a 2, sem xml)
  };
}

// Link do DANFE oficial (linkPDF do Bling é um PDF real). {temNota, link}
export async function getNotaLink(conta, id) {
  const get = GETS[conta];
  if (!get) throw new Error('Conta inválida.');
  const j = await get('/pedidos/vendas/' + id);
  const o = (j && j.data) || {};
  const notaId = acharNotaId(o);
  if (!notaId) return { temNota: false, link: null };
  const nj = await get('/nfe/' + notaId);
  const nota = (nj && nj.data) || {};
  const link = pick(nota.linkPDF, nota.linkPdf, nota.linkDanfe, nota.link);
  return { temNota: true, link: link || null };
}

// Objeto completo da nota (p/ renderizar a nossa 10x15).
export async function getNotaData(conta, id) {
  const get = GETS[conta];
  if (!get) throw new Error('Conta inválida.');
  const j = await get('/pedidos/vendas/' + id);
  const o = (j && j.data) || {};
  const notaId = acharNotaId(o);
  if (!notaId) return null;
  const nj = await get('/nfe/' + notaId);
  return (nj && nj.data) || null;
}

// Junta vários PDFs (buffers) num só.
export async function mergePdfs(bufs) {
  const out = await PDFDocument.create();
  for (const buf of bufs) {
    const src = await PDFDocument.load(buf);
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach((p) => out.addPage(p));
  }
  return Buffer.from(await out.save());
}

const brl = (n) => 'R$ ' + (Number(n) || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const fmtChave = (c) => String(c || '').replace(/\D/g, '').replace(/(.{4})/g, '$1 ').trim();
const fmtDoc = (d) => { d = String(d || '').replace(/\D/g, ''); if (d.length === 14) return d.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5'); if (d.length === 11) return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4'); return d; };
const fmtDataHora = (s) => { const m = String(s || '').match(/(\d{4})-(\d{2})-(\d{2})[T ](\d{2}:\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}` : String(s || '').slice(0, 16); };
const T = (v) => (v == null ? '' : (typeof v === 'object' ? (v['#text'] != null ? String(v['#text']) : '') : String(v)));

// Normaliza o XML autorizado (nfeProc/NFe) no que a DANFE precisa.
export function parseNfeXml(xml) {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', parseTagValue: false, trimValues: true });
  const doc = parser.parse(xml);
  const nfeProc = doc.nfeProc || doc;
  const NFe = nfeProc.NFe || doc.NFe;
  if (!NFe || !NFe.infNFe) return null;
  const inf = NFe.infNFe;
  const ide = inf.ide || {}; const emit = inf.emit || {}; const dest = inf.dest || {};
  const ee = emit.enderEmit || {}; const ed = dest.enderDest || {};
  let det = inf.det || []; if (!Array.isArray(det)) det = [det];
  const tot = (inf.total && inf.total.ICMSTot) || {};
  const prot = (nfeProc.protNFe && nfeProc.protNFe.infProt) || null;
  const ender = (e) => ({ logradouro: T(e.xLgr), numero: T(e.nro), bairro: T(e.xBairro), municipio: T(e.xMun), uf: T(e.UF), cep: T(e.CEP) });
  return {
    chave: T(inf['@Id']).replace(/^NFe/, ''),
    natOp: T(ide.natOp), mod: T(ide.mod), serie: T(ide.serie), nNF: T(ide.nNF), dhEmi: T(ide.dhEmi), tpNF: T(ide.tpNF),
    emit: { nome: T(emit.xNome), cnpj: T(emit.CNPJ), ie: T(emit.IE), ender: ender(ee) },
    dest: { nome: T(dest.xNome), doc: T(dest.CNPJ) || T(dest.CPF), ie: T(dest.IE), ender: ender(ed) },
    itens: det.map((d) => { const p = d.prod || {}; return { desc: T(p.xProd), ncm: T(p.NCM), cfop: T(p.CFOP), un: T(p.uCom), qtd: T(p.qCom), vProd: T(p.vProd) }; }),
    total: { vProd: T(tot.vProd), vNF: T(tot.vNF), vDesc: T(tot.vDesc), vFrete: T(tot.vFrete), vICMS: T(tot.vICMS) },
    prot: prot ? { numero: T(prot.nProt), data: T(prot.dhRecbto), cStat: T(prot.cStat), xMotivo: T(prot.xMotivo) } : null,
  };
}

// Busca o XML autorizado da NFe e normaliza.
export async function getNotaXmlParsed(conta, id) {
  const nota = await getNotaData(conta, id);
  const xmlUrl = nota && (nota.xml || nota.linkXml);
  if (!xmlUrl) return null;
  const r = await fetch(xmlUrl);
  if (!r.ok) return null;
  return parseNfeXml(await r.text());
}

// DANFE Etiqueta Simplificada (10x15) a partir do XML autorizado, com os campos obrigatórios.
export async function gerarDanfeEtiquetaPdf(conta, nfe) {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = await embedLogo(doc, conta);
  const W = 100 * MM, H = 150 * MM, m = 6 * MM;
  const page = doc.addPage([W, H]);
  const innerW = W - 2 * m;
  const hr = (yy, th = 0.6, col = rgb(0.75, 0.79, 0.85)) => page.drawLine({ start: { x: m, y: yy }, end: { x: W - m, y: yy }, thickness: th, color: col });
  let y = H - m;

  // Cabeçalho
  drawLogo(page, logo, m, y, 9 * MM);
  page.drawText('DANFE SIMPLIFICADO', { x: W - m - bold.widthOfTextAtSize('DANFE SIMPLIFICADO', 10), y: y - 8, size: 10, font: bold });
  const tp = nfe.tpNF === '0' ? '0 - ENTRADA' : '1 - SAÍDA';
  page.drawText('Doc. Auxiliar da NF-e · ' + tp, { x: W - m - reg.widthOfTextAtSize('Doc. Auxiliar da NF-e · ' + tp, 6.5), y: y - 18, size: 6.5, font: reg, color: rgb(0.4, 0.45, 0.52) });
  y -= 9 * MM + 4; hr(y, 1, rgb(0.05, 0.1, 0.17)); y -= 12;

  // Emitente
  page.drawText(nfe.emit.nome || '—', { x: m, y, size: ajustaFonte(bold, nfe.emit.nome || '—', innerW, 9.5, 7), font: bold }); y -= 11;
  page.drawText('CNPJ ' + fmtDoc(nfe.emit.cnpj) + (nfe.emit.ie ? '  IE ' + nfe.emit.ie : ''), { x: m, y, size: 7, font: reg, color: rgb(0.3, 0.35, 0.42) }); y -= 10;
  const ee = nfe.emit.ender;
  const endEmit = [ [ee.logradouro, ee.numero].filter(Boolean).join(', '), ee.bairro, [ee.municipio, ee.uf].filter(Boolean).join('/') ].filter(Boolean).join(' · ');
  if (endEmit) { page.drawText(endEmit, { x: m, y, size: 6.5, font: reg, color: rgb(0.4, 0.45, 0.52) }); y -= 11; }
  hr(y); y -= 12;

  // Identificação + natureza
  page.drawText('NF-e nº ' + nfe.nNF + '  Série ' + nfe.serie, { x: m, y, size: 8, font: bold });
  page.drawText('Emissão ' + fmtDataHora(nfe.dhEmi).slice(0, 10), { x: W - m - reg.widthOfTextAtSize('Emissão ' + fmtDataHora(nfe.dhEmi).slice(0, 10), 7), y, size: 7, font: reg, color: rgb(0.3, 0.35, 0.42) }); y -= 11;
  if (nfe.natOp) { page.drawText('Nat. operação: ' + nfe.natOp, { x: m, y, size: 7, font: reg, color: rgb(0.3, 0.35, 0.42) }); y -= 11; }
  hr(y); y -= 12;

  // Chave + barcode
  page.drawText('CHAVE DE ACESSO', { x: m, y, size: 6.5, font: reg, color: rgb(0.4, 0.45, 0.52) }); y -= 10;
  page.drawText(fmtChave(nfe.chave), { x: m, y, size: ajustaFonte(reg, fmtChave(nfe.chave), innerW, 8, 6), font: reg }); y -= 4;
  try {
    const png = await bwipjs.toBuffer({ bcid: 'code128', text: String(nfe.chave || '').replace(/\D/g, ''), scale: 2, height: 9, includetext: false, paddingwidth: 0, paddingheight: 0 });
    const img = await doc.embedPng(png);
    page.drawImage(img, { x: m, y: y - 30, width: innerW, height: 30 }); y -= 40;
  } catch {}
  page.drawText('Consulte em www.nfe.fazenda.gov.br/portal', { x: m, y, size: 6, font: reg, color: rgb(0.5, 0.55, 0.62) }); y -= 11;
  if (nfe.prot) { page.drawText('Protocolo ' + nfe.prot.numero + ' · ' + fmtDataHora(nfe.prot.data), { x: m, y, size: 6.5, font: reg, color: rgb(0.3, 0.35, 0.42) }); y -= 11; }
  hr(y); y -= 12;

  // Destinatário
  page.drawText('DESTINATÁRIO', { x: m, y, size: 6.5, font: reg, color: rgb(0.4, 0.45, 0.52) }); y -= 10;
  page.drawText(nfe.dest.nome || '—', { x: m, y, size: ajustaFonte(bold, nfe.dest.nome || '—', innerW, 9, 7), font: bold }); y -= 10;
  const ed = nfe.dest.ender;
  const linhaDest = [fmtDoc(nfe.dest.doc), [ed.municipio, ed.uf].filter(Boolean).join('/')].filter(Boolean).join(' · ');
  if (linhaDest) { page.drawText(linhaDest, { x: m, y, size: 7, font: reg, color: rgb(0.3, 0.35, 0.42) }); y -= 12; }
  hr(y); y -= 12;

  // Itens (compacto) + total
  const reserva = m + 24;
  page.drawText('ITEM', { x: m, y, size: 6.5, font: bold, color: rgb(0.4, 0.45, 0.52) });
  page.drawText('QTD', { x: W - m - 76, y, size: 6.5, font: bold, color: rgb(0.4, 0.45, 0.52) });
  page.drawText('VALOR', { x: W - m - 40, y, size: 6.5, font: bold, color: rgb(0.4, 0.45, 0.52) }); y -= 11;
  let mostrados = 0;
  for (const it of nfe.itens) {
    if (y < reserva + 22) break;
    const linhas = wrapText(reg, it.desc, innerW - 86, 7.5, 2);
    page.drawText(String(Number(it.qtd) || it.qtd || ''), { x: W - m - 76, y, size: 7.5, font: reg });
    page.drawText(brl(it.vProd), { x: W - m - bold.widthOfTextAtSize(brl(it.vProd), 7.5), y, size: 7.5, font: bold });
    for (let i = 0; i < linhas.length; i++) { page.drawText(linhas[i], { x: m, y, size: 7.5, font: reg }); y -= 10; }
    y -= 1; mostrados++;
  }
  if (mostrados < nfe.itens.length) { page.drawText('+ ' + (nfe.itens.length - mostrados) + ' itens', { x: m, y, size: 7, font: reg, color: rgb(0.45, 0.5, 0.58) }); y -= 11; }
  hr(y, 1, rgb(0.05, 0.1, 0.17)); y -= 15;
  page.drawText('VALOR TOTAL', { x: m, y, size: 10, font: bold });
  page.drawText(brl(nfe.total.vNF || nfe.total.vProd), { x: W - m - bold.widthOfTextAtSize(brl(nfe.total.vNF || nfe.total.vProd), 13), y: y - 1, size: 13, font: bold });
  return Buffer.from(await doc.save());
}

// Retorna o PDF da DANFE etiqueta (null se não houver nota/XML).
export async function getDanfeEtiqueta(conta, id) {
  const nfe = await getNotaXmlParsed(conta, id).catch(() => null);
  if (!nfe) return null;
  return gerarDanfeEtiquetaPdf(conta, nfe);
}

// Nota simplificada 10x15 (nossa), com os dados da NFe + código de barras da chave.
export async function gerarNotaSimplificadaPdf(ped, nota) {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = await embedLogo(doc, ped.conta);
  const W = 100 * MM, H = 150 * MM, m = 7 * MM;
  const page = doc.addPage([W, H]);
  let y = H - m;

  drawLogo(page, logo, m, y, 10 * MM);
  page.drawText('NF-e', { x: W - m - bold.widthOfTextAtSize('NF-e', 12), y: y - 10, size: 12, font: bold });
  const nserie = 'Nº ' + (nota.numero || '') + '  Série ' + (nota.serie || '');
  page.drawText(nserie, { x: W - m - reg.widthOfTextAtSize(nserie, 8), y: y - 22, size: 8, font: reg, color: rgb(0.35, 0.4, 0.48) });
  y -= 10 * MM + 6;
  const emissao = String(nota.dataEmissao || '').slice(0, 10).split('-').reverse().join('/');
  page.drawText('Emissão ' + emissao, { x: m, y, size: 7.5, font: reg, color: rgb(0.35, 0.4, 0.48) });
  y -= 10;
  page.drawLine({ start: { x: m, y }, end: { x: W - m, y }, thickness: 1, color: rgb(0.05, 0.1, 0.17) }); y -= 14;

  // Destinatário
  const c = nota.contato || {};
  page.drawText('DESTINATÁRIO', { x: m, y, size: 7, font: reg, color: rgb(0.35, 0.4, 0.48) }); y -= 13;
  page.drawText(c.nome || '—', { x: m, y, size: ajustaFonte(bold, c.nome || '—', W - 2 * m, 11, 8), font: bold }); y -= 13;
  const doc2 = (c.numeroDocumento || '').length > 11 ? 'CNPJ ' + c.numeroDocumento : (c.numeroDocumento ? 'CPF ' + c.numeroDocumento : '');
  const ce = c.endereco || {};
  const cidade = [ce.municipio, ce.uf].filter(Boolean).join('/');
  if (doc2 || cidade) { page.drawText([doc2, cidade].filter(Boolean).join(' · '), { x: m, y, size: 8, font: reg, color: rgb(0.25, 0.3, 0.38) }); y -= 14; }
  page.drawLine({ start: { x: m, y }, end: { x: W - m, y }, thickness: 0.6, color: rgb(0.84, 0.87, 0.92) }); y -= 13;

  // Itens
  page.drawText('ITEM', { x: m, y, size: 7, font: bold, color: rgb(0.35, 0.4, 0.48) });
  page.drawText('QTD', { x: W - m - 78, y, size: 7, font: bold, color: rgb(0.35, 0.4, 0.48) });
  page.drawText('TOTAL', { x: W - m - 42, y, size: 7, font: bold, color: rgb(0.35, 0.4, 0.48) }); y -= 12;
  const itens = Array.isArray(nota.itens) ? nota.itens : [];
  const reservaBottom = m + 108; // espaço p/ total + chave + barcode + rodapé
  let desenhados = 0;
  for (const it of itens) {
    if (y < reservaBottom) break;
    const linhas = wrapText(reg, it.descricao || '', W - 2 * m - 88, 8, 2); // nome grande quebra em até 2 linhas
    page.drawText(String(it.quantidade || 0), { x: W - m - 72, y, size: 8, font: reg });
    page.drawText(brl(it.valorTotal), { x: W - m - bold.widthOfTextAtSize(brl(it.valorTotal), 8), y, size: 8, font: bold });
    for (let i = 0; i < linhas.length; i++) { page.drawText(linhas[i], { x: m, y, size: 8, font: reg }); y -= 11; }
    y -= 2;
    desenhados++;
  }
  if (desenhados < itens.length) { page.drawText('+ ' + (itens.length - desenhados) + ' itens (ver DANFE)', { x: m, y, size: 7.5, font: reg, color: rgb(0.45, 0.5, 0.58) }); y -= 12; }

  y -= 2; page.drawLine({ start: { x: m, y }, end: { x: W - m, y }, thickness: 1, color: rgb(0.05, 0.1, 0.17) }); y -= 16;
  page.drawText('TOTAL', { x: m, y, size: 11, font: bold });
  page.drawText(brl(nota.valorNota), { x: W - m - bold.widthOfTextAtSize(brl(nota.valorNota), 13), y: y - 1, size: 13, font: bold }); y -= 20;

  // Chave de acesso + código de barras
  page.drawText('CHAVE DE ACESSO', { x: m, y, size: 7, font: reg, color: rgb(0.35, 0.4, 0.48) }); y -= 11;
  page.drawText(fmtChave(nota.chaveAcesso), { x: m, y, size: 7.5, font: reg }); y -= 6;
  try {
    const png = await bwipjs.toBuffer({ bcid: 'code128', text: String(nota.chaveAcesso || '').replace(/\D/g, ''), scale: 2, height: 9, includetext: false, paddingwidth: 0, paddingheight: 0 });
    const img = await doc.embedPng(png);
    const bw = W - 2 * m, bh = 34;
    page.drawImage(img, { x: m, y: y - bh, width: bw, height: bh }); y -= bh + 6;
  } catch {}
  if (nota.optanteSimplesNacional) page.drawText('Simples Nacional', { x: m, y, size: 7, font: reg, color: rgb(0.45, 0.5, 0.58) });
  const foot = 'Consulte em nfe.fazenda.gov.br';
  page.drawText(foot, { x: W - m - reg.widthOfTextAtSize(foot, 7), y, size: 7, font: reg, color: rgb(0.58, 0.64, 0.72) });
  return Buffer.from(await doc.save());
}

function ajustaFonte(font, texto, maxW, ini, min) {
  let s = ini;
  while (s > min && font.widthOfTextAtSize(texto, s) > maxW) s -= 1;
  return s;
}

// Quebra o texto em até maxLinhas linhas que caibam em maxW; corta a última com "…".
function wrapText(font, texto, maxW, size, maxLinhas) {
  const palavras = String(texto || '').split(/\s+/).filter(Boolean);
  const linhas = []; let cur = '';
  for (const w of palavras) {
    const teste = cur ? cur + ' ' + w : w;
    if (font.widthOfTextAtSize(teste, size) <= maxW) { cur = teste; continue; }
    if (cur) linhas.push(cur);
    cur = w;
    if (linhas.length >= maxLinhas) break;
  }
  if (cur && linhas.length < maxLinhas) linhas.push(cur);
  if (linhas.length >= maxLinhas) {
    let ult = linhas[maxLinhas - 1];
    const resto = palavras.join(' ');
    if (font.widthOfTextAtSize(resto, size) > font.widthOfTextAtSize(ult, size) + 1 || linhas.join(' ').length < resto.length) {
      while (ult.length > 1 && font.widthOfTextAtSize(ult + '…', maxW ? size : size) > maxW) ult = ult.slice(0, -1);
      linhas[maxLinhas - 1] = ult + '…';
    }
  }
  return linhas.length ? linhas : ['—'];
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

// Folha do pedido (10x15): logo, nº, cliente, itens.
export async function gerarFolhaPedidoPdf(ped) {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = await embedLogo(doc, ped.conta);
  const W = 100 * MM, H = 150 * MM, m = 7 * MM;
  const page = doc.addPage([W, H]);
  let y = H - m;
  drawLogo(page, logo, m, y, 11 * MM);
  const nTxt = '#' + ped.numero;
  const nS = 17;
  page.drawText(nTxt, { x: W - m - bold.widthOfTextAtSize(nTxt, nS), y: y - 13, size: nS, font: bold });
  const sub = LOGO_NOME[ped.conta] || '';
  page.drawText(sub, { x: W - m - reg.widthOfTextAtSize(sub, 8), y: y - 25, size: 8, font: reg, color: rgb(0.35, 0.4, 0.48) });
  y -= 13 * MM;
  page.drawLine({ start: { x: m, y }, end: { x: W - m, y }, thickness: 1, color: rgb(0.05, 0.1, 0.17) });
  y -= 16;
  page.drawText('Cliente', { x: m, y, size: 7.5, font: reg, color: rgb(0.35, 0.4, 0.48) }); y -= 13;
  page.drawText(ped.cliente || '—', { x: m, y, size: ajustaFonte(bold, ped.cliente || '—', W - 2 * m, 13, 9), font: bold }); y -= 20;
  page.drawText('ITEM', { x: m, y, size: 7.5, font: bold, color: rgb(0.35, 0.4, 0.48) });
  page.drawText('QTD', { x: W - m - 26, y, size: 7.5, font: bold, color: rgb(0.35, 0.4, 0.48) });
  y -= 5; page.drawLine({ start: { x: m, y }, end: { x: W - m, y }, thickness: 0.6, color: rgb(0.84, 0.87, 0.92) }); y -= 13;
  let totalItens = 0;
  for (const it of ped.itens) {
    totalItens += it.qtd;
    const nome = it.nome || '—';
    const fs2 = ajustaFonte(reg, nome, W - 2 * m - 30, 10, 7);
    page.drawText(nome, { x: m, y, size: fs2, font: reg });
    page.drawText('x' + it.qtd, { x: W - m - bold.widthOfTextAtSize('x' + it.qtd, 10), y, size: 10, font: bold });
    y -= 8; page.drawLine({ start: { x: m, y }, end: { x: W - m, y }, thickness: 0.4, color: rgb(0.93, 0.95, 0.97) }); y -= 11;
    if (y < m + 26) break;
  }
  y -= 4; page.drawLine({ start: { x: m, y }, end: { x: W - m, y }, thickness: 1, color: rgb(0.05, 0.1, 0.17) }); y -= 14;
  page.drawText('Total de itens', { x: m, y, size: 10, font: bold });
  page.drawText(String(totalItens), { x: W - m - bold.widthOfTextAtSize(String(totalItens), 10), y, size: 10, font: bold });
  const foot = 'Pedido #' + ped.numero;
  page.drawText(foot, { x: (W - reg.widthOfTextAtSize(foot, 7.5)) / 2, y: m - 2, size: 7.5, font: reg, color: rgb(0.58, 0.64, 0.72) });
  return Buffer.from(await doc.save());
}

// Folha do pedido + etiqueta(s) num PDF só (usado quando o pedido NÃO tem nota).
export async function gerarAmbosPdf(ped) {
  const out = await PDFDocument.create();
  for (const buf of [await gerarFolhaPedidoPdf(ped), await gerarEtiquetaRetiradaPdf(ped)]) {
    const src = await PDFDocument.load(buf);
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach((p) => out.addPage(p));
  }
  return Buffer.from(await out.save());
}

const MAX_ROLOS_CAIXA = 10; // máximo de rolos por caixa

function desenhaEtiqueta(page, ped, reg, bold, logo, caixaTxt) {
  const W = 100 * MM, H = 150 * MM, m = 8 * MM;
  let y = H - m;
  drawLogo(page, logo, m, y, 13 * MM);
  const tag = 'RETIRADA';
  const tS = 10, tW = bold.widthOfTextAtSize(tag, tS);
  page.drawRectangle({ x: W - m - tW - 16, y: y - 13 * MM + 2, width: tW + 16, height: 20, borderColor: rgb(0.05, 0.1, 0.17), borderWidth: 1.2, color: rgb(1, 1, 1) });
  page.drawText(tag, { x: W - m - tW - 8, y: y - 13 * MM + 8, size: tS, font: bold });
  y -= 13 * MM + 10;
  page.drawLine({ start: { x: m, y }, end: { x: W - m, y }, thickness: 0.8, dashArray: [3, 3], color: rgb(0.8, 0.85, 0.9) });
  y -= 28;
  // Pedido + caixa X/Y
  page.drawText('PEDIDO', { x: m, y, size: 10, font: reg, color: rgb(0.35, 0.4, 0.48) });
  if (caixaTxt) page.drawText('CAIXA', { x: W - m - reg.widthOfTextAtSize('CAIXA', 10), y, size: 10, font: reg, color: rgb(0.35, 0.4, 0.48) });
  y -= 42;
  page.drawText('#' + ped.numero, { x: m, y, size: 38, font: bold });
  if (caixaTxt) page.drawText(caixaTxt, { x: W - m - bold.widthOfTextAtSize(caixaTxt, 38), y, size: 38, font: bold });
  y -= 38;
  page.drawLine({ start: { x: m, y }, end: { x: W - m, y }, thickness: 0.8, dashArray: [3, 3], color: rgb(0.8, 0.85, 0.9) });
  y -= 22;
  page.drawText('DESTINATÁRIO', { x: m, y, size: 9, font: reg, color: rgb(0.35, 0.4, 0.48) }); y -= 20;
  page.drawText(ped.cliente || '—', { x: m, y, size: ajustaFonte(bold, ped.cliente || '—', W - 2 * m, 18, 11), font: bold }); y -= 20;
  for (const ln of [ped.endereco.linha, ped.endereco.cidade, ped.endereco.cep].filter(Boolean)) {
    page.drawText(ln, { x: m, y, size: ajustaFonte(reg, ln, W - 2 * m, 12, 8), font: reg, color: rgb(0.25, 0.3, 0.38) }); y -= 16;
  }
}

// Etiqueta de retirada (10x15): 1 por caixa (até 10 rolos cada), marcada X/Y.
export async function gerarEtiquetaRetiradaPdf(ped) {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = await embedLogo(doc, ped.conta);
  const caixas = Math.max(1, Math.ceil((Number(ped.rolos) || 0) / MAX_ROLOS_CAIXA));
  for (let i = 1; i <= caixas; i++) {
    const page = doc.addPage([100 * MM, 150 * MM]);
    desenhaEtiqueta(page, ped, reg, bold, logo, caixas > 1 ? (i + '/' + caixas) : '');
  }
  return Buffer.from(await doc.save());
}
