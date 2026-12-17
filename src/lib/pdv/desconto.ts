/** Desconto do PDV: digitado em % (padrão) ou em R$. O servidor recebe sempre o valor em reais. */
export type TipoDesconto = "PCT" | "RS";

/** Valor do desconto em reais, com 2 casas, nunca negativo nem maior que o subtotal. */
export function descontoEmReais(subtotal: number, digitado: number, tipo: TipoDesconto): number {
  if (!(digitado > 0) || !(subtotal > 0)) return 0;
  const reais = tipo === "PCT" ? (subtotal * Math.min(digitado, 100)) / 100 : digitado;
  return Math.round(Math.min(reais, subtotal) * 100) / 100;
}

/** Converte o número digitado ao trocar % ↔ R$, para o desconto continuar o mesmo. */
export function trocarTipoDesconto(subtotal: number, digitado: number, de: TipoDesconto): number {
  if (!(digitado > 0) || !(subtotal > 0)) return 0;
  const reais = descontoEmReais(subtotal, digitado, de);
  return de === "PCT" ? reais : Math.round((reais / subtotal) * 10000) / 100;
}
