/** Constantes dos marketplaces que as telas ("use client") também usam: sem prisma aqui. */
export const CANAL_ML = "MERCADO_LIVRE";

export type EtapaPedido = "AGUARDANDO_PAGAMENTO" | "SEM_VINCULO" | "GERANDO" | "AGUARDANDO_LIBERACAO" | "LIBERADO" | "CANCELADO" | "IGNORADO" | "ERRO";

export const ETAPAS: Record<EtapaPedido, { rotulo: string; pilula: string }> = {
  AGUARDANDO_PAGAMENTO: { rotulo: "Aguardando pagamento", pilula: "border-slate-300 bg-slate-50 text-slate-700" },
  SEM_VINCULO: { rotulo: "Falta ligar o produto", pilula: "border-amber-300 bg-amber-50 text-amber-800" },
  GERANDO: { rotulo: "Gerando a venda", pilula: "border-sky-300 bg-sky-50 text-sky-700" },
  AGUARDANDO_LIBERACAO: { rotulo: "Aguardando liberação", pilula: "border-sky-300 bg-sky-50 text-sky-700" },
  LIBERADO: { rotulo: "Recebido", pilula: "border-emerald-300 bg-emerald-50 text-emerald-700" },
  CANCELADO: { rotulo: "Cancelado", pilula: "border-red-300 bg-red-50 text-red-700" },
  IGNORADO: { rotulo: "Antes da integração", pilula: "border-slate-300 bg-slate-50 text-slate-500" },
  ERRO: { rotulo: "Com erro", pilula: "border-red-300 bg-red-50 text-red-700" },
};
export const etapa = (e: string) => ETAPAS[e as EtapaPedido] ?? { rotulo: e, pilula: "border-slate-300 bg-slate-50 text-slate-700" };

export type Desempenho = "GANHANDO" | "PERDENDO" | "ESTAVEL" | "SEM_VENDAS" | "PREJUIZO" | "PAUSADO";

export const DESEMPENHOS: Record<Desempenho, { rotulo: string; pilula: string; icone: string }> = {
  GANHANDO: { rotulo: "Ganhando", pilula: "border-emerald-300 bg-emerald-50 text-emerald-700", icone: "subindo" },
  PERDENDO: { rotulo: "Perdendo", pilula: "border-red-300 bg-red-50 text-red-700", icone: "caindo" },
  ESTAVEL: { rotulo: "Estável", pilula: "border-sky-300 bg-sky-50 text-sky-700", icone: "grafico" },
  SEM_VENDAS: { rotulo: "Sem vendas", pilula: "border-amber-300 bg-amber-50 text-amber-800", icone: "alerta" },
  PREJUIZO: { rotulo: "Prejuízo", pilula: "border-red-400 bg-red-100 text-red-800", icone: "atrasado" },
  PAUSADO: { rotulo: "Pausado", pilula: "border-slate-300 bg-slate-50 text-slate-600", icone: "relogio" },
};
export const desempenho = (d: string | null | undefined) => DESEMPENHOS[d as Desempenho] ?? null;

export const CATALOGO: Record<string, string> = {
  winning: "Ganhando o catálogo", sharing_first_place: "Dividindo o 1º lugar", competing: "Perdendo o catálogo", listed: "Só listado (não compete)",
};

export const STATUS_ANUNCIO: Record<string, string> = { active: "Ativo", paused: "Pausado", closed: "Encerrado", under_review: "Em revisão", inactive: "Inativo" };

export type EntradaClassificacao = {
  status: string; catalogoStatus: string | null; precoVencedor: number | null; precoParaGanhar: number | null;
  visitas30: number; visitas7: number; visitasAnt7: number; vendas30: number; vendas7: number; vendasAnt7: number;
  margemPct: number | null; margemMinima: number;
  /** nome que aparece no motivo (padrão "Mercado Livre") */
  marketplace?: string;
};

const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const variacao = (agora: number, antes: number) => (antes > 0 ? Math.round(((agora - antes) / antes) * 100) : agora > 0 ? 100 : 0);

/**
 * Ganhando ou perdendo, com o motivo em uma frase. A ordem importa: pausado, prejuízo, catálogo perdido,
 * sem vendas, e depois a tendência dos últimos 7 dias contra os 7 anteriores (vendas pesam mais que visitas).
 */
export function classificarAnuncio(e: EntradaClassificacao): { desempenho: Desempenho; motivo: string } {
  const margemBaixa = e.margemPct != null && e.margemPct >= 0 && e.margemPct < e.margemMinima ? ` Margem ${e.margemPct.toFixed(1)}%, abaixo da mínima de ${e.margemMinima}%.` : "";
  if (e.status !== "active") return { desempenho: "PAUSADO", motivo: e.status === "paused" ? `Pausado no ${e.marketplace ?? "Mercado Livre"} (sem estoque ou pausado à mão).` : "Anúncio não está ativo." };
  if (e.margemPct != null && e.margemPct < 0) return { desempenho: "PREJUIZO", motivo: `Cada venda dá prejuízo: margem ${e.margemPct.toFixed(1)}% depois de tarifa, frete, imposto e custo.` };
  if (e.catalogoStatus === "competing") {
    const venc = e.precoVencedor != null ? ` O vencedor vende a ${reais(e.precoVencedor)}` : "";
    const ganhar = e.precoParaGanhar != null ? `; para ganhar, ${reais(e.precoParaGanhar)}.` : venc ? "." : "";
    return { desempenho: "PERDENDO", motivo: `Perdendo o catálogo.${venc}${ganhar}${margemBaixa}` };
  }
  if (e.vendas30 === 0) return { desempenho: "SEM_VENDAS", motivo: `${e.visitas30} visita(s) e nenhuma venda em 30 dias${e.visitas30 >= 50 ? ": muita visita sem venda, reveja preço, fotos e frete" : e.visitas30 < 10 ? ": quase ninguém vê, reveja título e categoria" : ""}.${margemBaixa}` };
  const dv = variacao(e.vendas7, e.vendasAnt7), dvis = variacao(e.visitas7, e.visitasAnt7);
  const tend = `Vendas ${e.vendas7} × ${e.vendasAnt7} e visitas ${e.visitas7} × ${e.visitasAnt7} (últimos 7 dias × 7 anteriores).`;
  if (e.catalogoStatus === "winning" || e.vendas7 > e.vendasAnt7 || (e.vendas7 === e.vendasAnt7 && dvis >= 20)) {
    return { desempenho: "GANHANDO", motivo: `${e.catalogoStatus === "winning" ? "Ganhando o catálogo. " : ""}${tend}${margemBaixa}` };
  }
  if (e.vendas7 < e.vendasAnt7 || dvis <= -20) return { desempenho: "PERDENDO", motivo: `${dv < 0 ? `Vendas caíram ${-dv}%. ` : ""}${tend}${margemBaixa}` };
  return { desempenho: "ESTAVEL", motivo: `${tend}${margemBaixa}` };
}

/** Anúncio não encerrado. Os ligados antes da análise não têm situação (null): `status: { not }` os deixaria de fora. */
export const NAO_ENCERRADO = { OR: [{ status: null }, { status: { not: "closed" } }] };
