/** Constantes e contas da Shopee que as telas ("use client") também usam: sem prisma aqui. */
import { calcularCustos, type Custos } from "./custosCalc";

export const CANAL_SHOPEE = "SHOPEE";

/** Endereço da API da Shopee para lojas do Brasil (Open Platform v2). */
export const HOST_SHOPEE_BR = "https://openplatform.shopee.com.br";
export const HOSTS_SHOPEE: { host: string; rotulo: string }[] = [
  { host: HOST_SHOPEE_BR, rotulo: "Brasil (produção)" },
  { host: "https://partner.shopeemobile.com", rotulo: "Global (produção)" },
  { host: "https://partner.test-stable.shopeemobile.com", rotulo: "Teste (sandbox)" },
];

/** Atalhos das telas da Shopee (topo de cada tela). */
export const ATALHOS_SHOPEE = [
  { href: "/marketplaces?canal=SHOPEE", rotulo: "Pedidos", icone: "gerenciar" },
  { href: "/marketplaces/shopee/anuncios", rotulo: "Anúncios", icone: "etiqueta" },
  { href: "/marketplaces/shopee/publicar", rotulo: "Publicar", icone: "mais" },
  { href: "/marketplaces/shopee/custos", rotulo: "Calculadora", icone: "caixa" },
  { href: "/marketplaces/shopee/atendimento", rotulo: "Atendimento", icone: "atendimento" },
  { href: "/marketplaces/shopee/promocoes", rotulo: "Promoções", icone: "percentual" },
];

/** Faixa da tarifa da Shopee: a partir de `de` reais, comissão `pct` % + `fixa` reais por item vendido. */
export type FaixaTarifa = { de: number; pct: number; fixa: number };

/**
 * Tabela de comissão para vendedor CNPJ (Central do Vendedor, 2026): até R$ 79,99 20% + R$ 4,50 por item (era R$ 4,00
 * até 30/09/2026); de R$ 80 a 99,99 14% + R$ 16; de R$ 100 a 199,99 14% + R$ 20; de R$ 200 a 499,99 14% + R$ 26;
 * a partir de R$ 500 14% + R$ 28. Abaixo de R$ 8 a taxa fixa é a metade do preço. A tabela muda: confira na Central do
 * Vendedor e ajuste em Marketplaces › Shopee (o lucro real dos pedidos vem do repasse da Shopee, não daqui).
 */
export const FAIXAS_PADRAO: FaixaTarifa[] = [
  { de: 0, pct: 20, fixa: 4.5 },
  { de: 80, pct: 14, fixa: 16 },
  { de: 100, pct: 14, fixa: 20 },
  { de: 200, pct: 14, fixa: 26 },
  { de: 500, pct: 14, fixa: 28 },
];

const arred = (v: number) => Math.round(v * 100) / 100;

/** Lê as faixas salvas (JSON) ou devolve a tabela padrão. Faixas inválidas são ignoradas. */
export function faixasDe(j: unknown): FaixaTarifa[] {
  const l = Array.isArray(j) ? (j as FaixaTarifa[]).filter((f) => Number.isFinite(Number(f?.de)) && Number.isFinite(Number(f?.pct)) && Number.isFinite(Number(f?.fixa))) : [];
  return (l.length ? l.map((f) => ({ de: Number(f.de), pct: Number(f.pct), fixa: Number(f.fixa) })) : FAIXAS_PADRAO).sort((a, b) => a.de - b.de);
}

/** Texto das faixas para o campo da tela: uma por linha, "a partir de; %; taxa fixa". */
export const faixasTexto = (l: FaixaTarifa[]) => l.map((f) => `${f.de.toFixed(2).replace(".", ",")}; ${String(f.pct).replace(".", ",")}; ${f.fixa.toFixed(2).replace(".", ",")}`).join("\n");

/** Comissão da Shopee para um preço (por unidade). `extra` = taxa a mais por item da configuração. */
export function tarifaShopee(preco: number, faixas: FaixaTarifa[] = FAIXAS_PADRAO, extra = 0): { pct: number; fixa: number; total: number } {
  const f = [...faixas].sort((a, b) => a.de - b.de).filter((x) => preco >= x.de).pop() ?? faixas[0] ?? FAIXAS_PADRAO[0];
  const fixa = arred((preco < 8 ? Math.min(f.fixa, preco / 2) : f.fixa) + extra);
  return { pct: f.pct, fixa, total: arred((preco * f.pct) / 100 + fixa) };
}

/** Situação do anúncio na Shopee → a mesma usada no Mercado Livre (active, paused, closed, under_review). */
export function statusAnuncioShopee(s: string | null | undefined) {
  switch ((s ?? "").toUpperCase()) {
    case "NORMAL": return "active";
    case "UNLIST": return "paused";
    case "REVIEWING": case "SELLER_DELETE_PENDING": return "under_review";
    case "BANNED": return "inactive";
    case "DELETED": case "SHOPEE_DELETE": case "SELLER_DELETE": return "closed";
    default: return s ? s.toLowerCase() : null;
  }
}

/** Situações do pedido na Shopee. */
export const STATUS_PEDIDO_SHOPEE: Record<string, string> = {
  UNPAID: "Aguardando pagamento", READY_TO_SHIP: "Pronto para enviar", PROCESSED: "Processado", RETRY_SHIP: "Reenviar",
  SHIPPED: "Enviado", TO_CONFIRM_RECEIVE: "Aguardando confirmação", IN_CANCEL: "Cancelamento pedido", CANCELLED: "Cancelado",
  TO_RETURN: "Devolução", COMPLETED: "Concluído", INVOICE_PENDING: "Aguardando nota fiscal",
};

/** Devoluções/reembolsos da Shopee. */
export const STATUS_DEVOLUCAO_SHOPEE: Record<string, string> = {
  REQUESTED: "Pedida pelo comprador", ACCEPTED: "Aceita (reembolso)", CANCELLED: "Cancelada pelo comprador", JUDGING: "Em análise da Shopee",
  CLOSED: "Encerrada", PROCESSING: "Em andamento", SELLER_DISPUTE: "Contestada por você", REFUND_PAID: "Reembolso pago",
};

// ---------- custos (conta pura: a calculadora da tela refaz enquanto a pessoa digita)


export type ParamShopee = { custo: number; impostoPct: number; embalagem: number; outrosPct: number; faixas?: FaixaTarifa[]; extra?: number; ads?: number };

/** Quadro de custos de um preço na Shopee: comissão da faixa + taxa fixa por item; o frete grátis já está na comissão. */
export function custosShopee(preco: number, p: ParamShopee): Custos & { tarifaPct: number; tarifaFixa: number } {
  const t = tarifaShopee(preco, p.faixas, p.extra ?? 0);
  return { ...calcularCustos({ preco, custo: p.custo, tarifaPct: t.pct, tarifaFixa: t.fixa, frete: 0, impostoPct: p.impostoPct, embalagem: p.embalagem, outrosPct: p.outrosPct, ads: p.ads }), tarifaPct: t.pct, tarifaFixa: t.fixa };
}

/**
 * Preço para chegar na margem pedida (lucro ÷ preço). A comissão e a taxa fixa mudam por faixa de preço, então
 * calcula, confere a faixa do preço achado e refaz até estabilizar. Arredonda para ,90 para cima.
 */
export function precoParaMargemShopee(margemPct: number, p: ParamShopee): { preco: number; custos: ReturnType<typeof custosShopee> } | null {
  let preco = Math.max(1, p.custo * 2 || 10);
  for (let i = 0; i < 10; i++) {
    const t = tarifaShopee(preco, p.faixas, p.extra ?? 0);
    const varPct = (t.pct + p.impostoPct + p.outrosPct + margemPct) / 100;
    if (varPct >= 0.95) return null;
    const novo = arred((p.custo + t.fixa + p.embalagem + (p.ads ?? 0)) / (1 - varPct));
    if (Math.abs(novo - preco) < 0.01) break;
    preco = novo;
  }
  let bonito = Math.floor(preco) + 0.9 >= preco ? Math.floor(preco) + 0.9 : Math.floor(preco) + 1.9;
  // na troca de faixa o ,90 pode cair numa taxa fixa maior: sobe até a margem fechar
  for (let i = 0; i < 40 && custosShopee(bonito, p).margemPct < margemPct; i++) bonito += 1;
  return { preco: arred(bonito), custos: custosShopee(arred(bonito), p) };
}
