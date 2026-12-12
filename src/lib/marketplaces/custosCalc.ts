/** Conta dos custos de um anúncio, sem banco nem API: a calculadora da tela refaz a conta enquanto a pessoa digita. */

/** A partir deste preço o frete grátis é obrigatório no Mercado Livre e o vendedor paga parte dele. */
export const FRETE_GRATIS_A_PARTIR = 79;

export const TIPOS_ANUNCIO: Record<string, string> = { gold_special: "Clássico", gold_pro: "Premium" };

export type ParamCustos = {
  preco: number; custo: number; tarifaPct: number; tarifaFixa: number; frete: number; impostoPct: number; embalagem: number; outrosPct: number;
};

export type Custos = ParamCustos & {
  tarifa: number; imposto: number; outros: number; totalCustos: number; recebe: number; lucro: number; margemPct: number; markupPct: number;
};

const arred = (v: number) => Math.round(v * 100) / 100;

export function calcularCustos(p: ParamCustos): Custos {
  const tarifa = arred((p.preco * p.tarifaPct) / 100 + p.tarifaFixa);
  const imposto = arred((p.preco * p.impostoPct) / 100);
  const outros = arred((p.preco * p.outrosPct) / 100);
  const totalCustos = arred(p.custo + tarifa + p.frete + imposto + outros + p.embalagem);
  const lucro = arred(p.preco - totalCustos);
  return {
    ...p, tarifa, imposto, outros, totalCustos, lucro,
    recebe: arred(p.preco - tarifa - p.frete),
    margemPct: p.preco > 0 ? arred((lucro / p.preco) * 100) : 0,
    markupPct: p.custo > 0 ? arred(((p.preco - p.custo) / p.custo) * 100) : 0,
  };
}

/** Faixa de cor da margem: vermelho com prejuízo, amarelo abaixo da mínima, verde acima. */
export const corMargem = (margemPct: number, minima: number) =>
  margemPct < 0 ? "text-red-700" : margemPct < minima ? "text-amber-700" : "text-emerald-700";
