import { Prisma } from "@prisma/client";
import { dividirDesconto } from "@/lib/fiscal/desconto";

/**
 * Serviços da OS faturados por outra empresa do grupo (pedido do Luiz, 24/11/2026): a OS é da MXTECH (peças e
 * serviços), mas a mão de obra pode sair pela VFX INFO SERVICE (só serviços, alíquota menor). Nesse caso:
 *  - a NFS-e dos serviços sai pelo CNPJ/certificado da VFX e a NF-e das peças continua pela MXTECH;
 *  - cada parcela da OS vira duas contas a receber: a parte das peças (com frete e outros) na MXTECH e a dos
 *    serviços na VFX (plano de contas, forma de pagamento, centro de custo e Inter/boleto da VFX);
 *  - a OS continua só nas listas da MXTECH; na VFX aparece só a conta a receber, com o link para a OS.
 */

const r2 = (v: number) => Math.round(v * 100) / 100;

type Totais = { totalProdutos: Prisma.Decimal | number; totalServicos: Prisma.Decimal | number; desconto: Prisma.Decimal | number; total: Prisma.Decimal | number };

/** Empresa que fatura os serviços, quando é outra que não a da OS (null = tudo pela empresa da OS). */
export const empresaDosServicos = (o: { empresaId: string | null; empresaServicosId: string | null }) =>
  o.empresaServicosId && o.empresaServicosId !== o.empresaId ? o.empresaServicosId : null;

/** Valor dos serviços já com a parte deles no desconto geral (o mesmo da NFS-e). */
export function valorServicos(o: Omit<Totais, "total">) {
  const p = Number(o.totalProdutos), s = Number(o.totalServicos);
  return r2(Math.max(0, s) - dividirDesconto(p, s, Number(o.desconto)).servicos);
}

/** Divide a OS: serviços (com a parte do desconto) e o resto (peças, frete e outros). */
export function divisaoOs(o: Totais) {
  const total = Number(o.total);
  const servicos = Math.min(total, Math.max(0, valorServicos(o)));
  return { servicos, pecas: r2(total - servicos), total };
}

/**
 * Parte dos serviços em cada parcela, na proporção do valor da parcela; a última fecha a conta (os centavos do
 * arredondamento) para a soma bater com o valor dos serviços.
 */
export function servicosPorParcela(parcelas: { valor: Prisma.Decimal | number }[], servicos: number, total: number) {
  if (!parcelas.length || !(total > 0) || !(servicos > 0)) return parcelas.map(() => 0);
  const partes = parcelas.map((p) => r2((Number(p.valor) * servicos) / total));
  partes[partes.length - 1] = r2(servicos - partes.slice(0, -1).reduce((s, x) => s + x, 0));
  return partes.map((x, i) => Math.min(Math.max(0, x), Number(parcelas[i].valor)));
}

/**
 * SQL do valor dos serviços faturados por outra empresa (0 quando a OS fatura tudo). `o` = apelido da OrdemServico.
 * Para os relatórios separarem o faturamento: a empresa da OS fica com total − isto; a dos serviços, com isto.
 */
export const sqlServicosFora = (o = "o") => Prisma.raw(
  `(CASE WHEN ${o}."empresaServicosId" IS NOT NULL AND ${o}."empresaServicosId" IS DISTINCT FROM ${o}."empresaId" THEN ` +
  `ROUND((GREATEST(${o}."totalServicos", 0) - COALESCE(${o}."desconto", 0) * GREATEST(${o}."totalServicos", 0) / NULLIF(GREATEST(${o}."totalProdutos", 0) + GREATEST(${o}."totalServicos", 0), 0))::numeric, 2) ELSE 0 END)`,
);

/**
 * Faturamento por etapas (pedido do Luiz, 11/12/2026): na OS de obra, parte dos itens (ex.: a mão de obra fixa) é
 * faturada antes da conclusão, em etapas; o resto (automação, rede...) sai na conclusão. Cada item leva o número da
 * etapa (nulo = conclusão). A etapa leva a sua parte do desconto geral na proporção do valor dos itens; frete e
 * outros ficam na conclusão. A conclusão fatura o total da OS menos o que as etapas já faturaram.
 */
type ItemEtapa = { subtotal: Prisma.Decimal | number; etapa: number | null };
export type ParteOs = { totalProdutos: number; totalServicos: number; desconto: number; total: number };

const soma = (l: ItemEtapa[]) => r2(l.reduce((s, i) => s + Number(i.subtotal), 0));

/** Valores de uma etapa (ainda não faturada) pelos itens marcados com ela. */
export function valoresEtapa(o: { desconto: Prisma.Decimal | number }, produtos: ItemEtapa[], servicos: ItemEtapa[], etapa: number): ParteOs {
  const bp = soma(produtos.filter((i) => i.etapa === etapa)), bs = soma(servicos.filter((i) => i.etapa === etapa));
  const base = soma(produtos) + soma(servicos);
  const desconto = base > 0 ? Math.min(r2(bp + bs), r2((Number(o.desconto) * (bp + bs)) / base)) : 0;
  return { totalProdutos: bp, totalServicos: bs, desconto, total: r2(bp + bs - desconto) };
}

/** O que fica para a conclusão: itens sem etapa ou de etapa ainda não faturada, frete, outros e o resto do desconto. */
export function parteConclusao(o: { desconto: Prisma.Decimal | number; total: Prisma.Decimal | number }, produtos: ItemEtapa[], servicos: ItemEtapa[],
  faturadas: { numero: number; desconto: Prisma.Decimal | number; total: Prisma.Decimal | number }[]): ParteOs {
  const nums = new Set(faturadas.map((e) => e.numero));
  const resta = (i: ItemEtapa) => i.etapa == null || !nums.has(i.etapa);
  return {
    totalProdutos: soma(produtos.filter(resta)), totalServicos: soma(servicos.filter(resta)),
    desconto: Math.max(0, r2(Number(o.desconto) - faturadas.reduce((s, e) => s + Number(e.desconto), 0))),
    total: r2(Number(o.total) - faturadas.reduce((s, e) => s + Number(e.total), 0)),
  };
}

/** Reparte `total` nas parcelas mantendo a proporção entre elas (a última fecha os centavos). */
export function reajustarValores<T extends { valor: Prisma.Decimal | number }>(parcelas: T[], total: number): (T & { valor: number })[] {
  const atual = parcelas.reduce((s, p) => s + Number(p.valor), 0);
  if (!parcelas.length) return [];
  const novos = parcelas.map((p) => (atual > 0 ? r2((Number(p.valor) * total) / atual) : r2(total / parcelas.length)));
  novos[novos.length - 1] = r2(total - novos.slice(0, -1).reduce((s, x) => s + x, 0));
  return parcelas.map((p, i) => ({ ...p, valor: novos[i] }));
}
