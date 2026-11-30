import { createHash } from "node:crypto";
import { prisma, type Tx } from "@/lib/db";
import { empresaPrincipalId, naLoja } from "@/lib/empresa/loja";
import { normalizar, numeroBr } from "./planilha";

/**
 * O backup do Gestão Click não traz os produtos de parte dos orçamentos (no backup de 22/11/2026, 231 de 634
 * orçamentos vieram sem nenhuma linha em orcamentos_produtos, embora o cabeçalho tenha o valor dos produtos).
 * Vendas e OS vieram completas. Aqui buscamos esses itens pela API do Gestão Click e completamos SÓ os orçamentos
 * migrados que estão sem nenhum produto: nada é apagado, os serviços, parcelas, situação e total ficam como estão.
 */

export const API_GC = "https://api.gestaoclick.com";

export type ResultadoCompletar = {
  simulado: boolean;
  semProdutos: number;
  achadosNaApi: number;
  completados: number;
  itens: number;
  naoAchados: number[];
  diferentes: { numero: number; esperado: number; itens: number }[];
  semItensNaApi: number[];
  paginas: number;
};

type Obj = Record<string, unknown>;
type Buscar = (url: string, init: RequestInit) => Promise<Response>;

const txt = (v: unknown) => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => (typeof v === "number" ? v : numeroBr(txt(v)));
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Itens de produto de um orçamento da API (aceita produtos[].produto{…} ou produtos[]{…}). */
export function itensDaApi(o: Obj) {
  const lista = Array.isArray(o.produtos) ? (o.produtos as Obj[]) : [];
  return lista.map((x) => (x && typeof x.produto === "object" && x.produto ? (x.produto as Obj) : x)).map((p) => {
    const quantidade = num(p.quantidade) || 1, valorUnit = num(p.valor_venda ?? p.valor_unitario ?? p.valor);
    const desconto = num(p.desconto_valor ?? p.desconto);
    const subtotal = num(p.valor_total ?? p.subtotal) || Math.max(0, quantidade * valorUnit - desconto);
    return { nome: txt(p.nome_produto ?? p.nome ?? p.descricao).trim(), detalhes: txt(p.detalhes).trim() || null, quantidade, valorUnit, desconto, subtotal };
  }).filter((p) => p.nome);
}

/** Número do orçamento no Gestão Click (o que aparece na tela e no backup). */
const numeroDaApi = (o: Obj) => Number(txt(o.codigo ?? o.numero ?? o.numero_orcamento).replace(/\D/g, "")) || 0;

/** Lê todas as páginas de /orcamentos (máx. 3 requisições por segundo na API do Gestão Click). */
async function lerOrcamentosDaApi(tokens: { acesso: string; secreto: string }, buscar: Buscar, pausa: number) {
  const porNumero = new Map<number, Obj>();
  let pagina = 1, paginas = 0;
  for (; pagina <= 500; pagina++) {
    let resp: Response | null = null;
    for (let tentativa = 0; tentativa < 4; tentativa++) {
      resp = await buscar(`${API_GC}/orcamentos?pagina=${pagina}`, { headers: { "access-token": tokens.acesso, "secret-access-token": tokens.secreto, accept: "application/json" } });
      if (resp.status !== 429) break;
      await esperar(1500 * (tentativa + 1));
    }
    if (!resp) break;
    if (resp.status === 401 || resp.status === 403) throw new Error("O Gestão Click recusou os tokens da API. Confira o token de acesso e o token secreto.");
    if (!resp.ok) throw new Error(`A API do Gestão Click respondeu ${resp.status} na página ${pagina}: ${(await resp.text()).slice(0, 200)}`);
    const corpo = (await resp.json()) as Obj;
    const dados = Array.isArray(corpo.data) ? (corpo.data as Obj[]) : [];
    paginas++;
    for (const o of dados) { const n = numeroDaApi(o); if (n) porNumero.set(n, o); }
    const meta = (corpo.meta ?? {}) as Obj;
    const total = Number(meta.total_paginas ?? 0);
    if (!dados.length || (total && pagina >= total) || (!total && !meta.proxima_pagina && !meta.proxima_url)) break;
    await esperar(pausa);
  }
  return { porNumero, paginas };
}

/** Produto pelo nome (o Gestão Click referencia pelo nome); se não existir mais, entra inativo e sem estoque, como na migração. */
async function produtoPorNome(tx: Tx, nome: string, valor: number) {
  const ativo = await tx.produto.findFirst({ where: { nome: { equals: nome, mode: "insensitive" } }, orderBy: [{ ativo: "desc" }, { createdAt: "asc" }], select: { id: true } });
  if (ativo) return ativo;
  const chave = normalizar(nome);
  return tx.produto.upsert({
    where: { idLegado: `produto-orc:${chave}` }, update: {}, select: { id: true },
    create: { codigo: "GC-" + createHash("sha1").update(chave).digest("hex").slice(0, 8).toUpperCase(), nome: nome.slice(0, 200), precoVenda: valor.toFixed(2), ativo: false, controlaEstoque: false, idLegado: `produto-orc:${chave}` },
  });
}

/**
 * Completa os produtos dos orçamentos migrados do Gestão Click que ficaram sem nenhum produto. Seguro para rodar de
 * novo: um orçamento que já tem produto (completado antes ou mexido à mão) nunca é tocado.
 */
export async function completarProdutosOrcamentosGc(opts: {
  empresaId: string; acesso: string; secreto: string; simular: boolean; buscar?: Buscar; pausaMs?: number;
}): Promise<ResultadoCompletar> {
  const { empresaId, simular } = opts;
  const principal = await empresaPrincipalId();
  const daEmpresa = empresaId === principal ? { OR: [{ empresaId }, { empresaId: null }] } : { empresaId };
  const candidatos = (await prisma.orcamento.findMany({
    where: { AND: [daEmpresa, { idLegado: { contains: "orcamento:" } }, { produtos: { none: {} } }] },
    select: { id: true, numero: true, idLegado: true, total: true, totalServicos: true, frete: true, desconto: true, tipo: true },
  })).map((o) => ({ ...o, numeroGc: Number(/orcamento:(\d+)$/.exec(o.idLegado ?? "")?.[1] ?? 0), esperado: Number(o.total) - Number(o.totalServicos) - Number(o.frete) + Number(o.desconto) }))
    .filter((o) => o.numeroGc && o.esperado > 0.05);

  const r: ResultadoCompletar = { simulado: simular, semProdutos: candidatos.length, achadosNaApi: 0, completados: 0, itens: 0, naoAchados: [], diferentes: [], semItensNaApi: [], paginas: 0 };
  if (!candidatos.length) return r;
  const { porNumero, paginas } = await lerOrcamentosDaApi({ acesso: opts.acesso.trim(), secreto: opts.secreto.trim() }, opts.buscar ?? fetch, opts.pausaMs ?? 400);
  r.paginas = paginas;

  for (const c of candidatos.sort((a, b) => a.numeroGc - b.numeroGc)) {
    const daApi = porNumero.get(c.numeroGc);
    if (!daApi) { r.naoAchados.push(c.numeroGc); continue; }
    r.achadosNaApi++;
    const itens = itensDaApi(daApi);
    if (!itens.length) { r.semItensNaApi.push(c.numeroGc); continue; }
    const soma = itens.reduce((a, x) => a + x.subtotal, 0);
    if (Math.abs(soma - c.esperado) > 0.05) r.diferentes.push({ numero: c.numeroGc, esperado: Math.round(c.esperado * 100) / 100, itens: Math.round(soma * 100) / 100 });
    if (simular) { r.completados++; r.itens += itens.length; continue; }
    const feito = await naLoja(empresaId, () => prisma.$transaction(async (tx) => {
      // de novo dentro da transação: se alguém lançou produto neste meio tempo, não mexe
      if (await tx.orcamentoItem.count({ where: { orcamentoId: c.id } })) return false;
      for (const [i, it] of itens.entries()) {
        const produto = await produtoPorNome(tx, it.nome, it.valorUnit);
        await tx.orcamentoItem.create({ data: { orcamentoId: c.id, ordem: i + 1, produtoId: produto.id, detalhes: it.detalhes, quantidade: it.quantidade, valorUnit: it.valorUnit.toFixed(2), desconto: it.desconto.toFixed(2), subtotal: it.subtotal.toFixed(2) } });
      }
      // o total do Gestão Click continua o mesmo; só o subtotal de produtos (que estava zerado) passa a aparecer
      await tx.orcamento.update({ where: { id: c.id }, data: { totalProdutos: soma.toFixed(2), tipo: "PRODUTO" } });
      await tx.orcamentoHistorico.create({ data: { orcamentoId: c.id, descricao: `Produtos completados pela API do Gestão Click (${itens.length} itens; o backup não os trazia)` } });
      return true;
    }, { timeout: 30000 }));
    if (feito) { r.completados++; r.itens += itens.length; }
  }
  return r;
}
