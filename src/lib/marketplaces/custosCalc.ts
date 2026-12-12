/** Conta dos custos de um anúncio, sem banco nem API: a calculadora da tela refaz a conta enquanto a pessoa digita. */

/** A partir deste preço o frete grátis é obrigatório no Mercado Livre e o vendedor paga parte dele. */
export const FRETE_GRATIS_A_PARTIR = 79;

export const TIPOS_ANUNCIO: Record<string, string> = { gold_special: "Clássico", gold_pro: "Premium" };

export type ParamCustos = {
  preco: number; custo: number; tarifaPct: number; tarifaFixa: number; frete: number; impostoPct: number; embalagem: number; outrosPct: number;
  /** Mercado Ads por unidade vendida (gasto dos últimos 30 dias ÷ unidades vendidas) */
  ads?: number;
  /** parte do desconto de uma promoção bancada pelo Mercado Livre (R$ por unidade, entra como receita) */
  ajudaML?: number;
};

export type Custos = ParamCustos & {
  tarifa: number; imposto: number; outros: number; totalCustos: number; recebe: number; lucro: number; margemPct: number; markupPct: number;
};

const arred = (v: number) => Math.round(v * 100) / 100;

export function calcularCustos(p: ParamCustos): Custos {
  const tarifa = arred((p.preco * p.tarifaPct) / 100 + p.tarifaFixa);
  const imposto = arred((p.preco * p.impostoPct) / 100);
  const outros = arred((p.preco * p.outrosPct) / 100);
  const totalCustos = arred(p.custo + tarifa + p.frete + imposto + outros + p.embalagem + (p.ads ?? 0));
  const lucro = arred(p.preco + (p.ajudaML ?? 0) - totalCustos);
  return {
    ...p, tarifa, imposto, outros, totalCustos, lucro,
    recebe: arred(p.preco + (p.ajudaML ?? 0) - tarifa - p.frete),
    margemPct: p.preco > 0 ? arred((lucro / p.preco) * 100) : 0,
    markupPct: p.custo > 0 ? arred(((p.preco - p.custo) / p.custo) * 100) : 0,
  };
}

/** Faixa de cor da margem: vermelho com prejuízo, amarelo abaixo da mínima, verde acima. */
export const corMargem = (margemPct: number, minima: number) =>
  margemPct < 0 ? "text-red-700" : margemPct < minima ? "text-amber-700" : "text-emerald-700";

/** Mercado Ads por unidade vendida: o gasto de 30 dias dividido por todas as unidades vendidas no período. */
export const adsPorUnidade = (custo30: number | null | undefined, vendas30: number | null | undefined) =>
  custo30 && vendas30 && vendas30 > 0 ? Math.round((Number(custo30) / vendas30) * 100) / 100 : 0;
