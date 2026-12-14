/**
 * Marketplaces do "motor" (TikTok Shop e os próximos: Amazon, Magalu, Shein). Tudo o que as telas ("use client")
 * também usam fica aqui, sem prisma: nome, cores do selo, links, o que a API de cada um permite e a conta da tarifa.
 *
 * O Mercado Livre e a Shopee têm código próprio (mercadolivre.ts, shopee.ts); os canais daqui usam o mesmo motor
 * (motor/motor.ts) e só mudam o "adaptador" que fala com a API de cada marketplace.
 */
import { calcularCustos, type Custos } from "../custosCalc";

export type CanalMotor = "TIKTOK";

/** Comissão por faixa de preço: a partir de `de` reais, `pct` % + `fixa` reais por item vendido. */
export type FaixaTarifa = { de: number; pct: number; fixa: number };

export type InfoCanal = {
  canal: CanalMotor;
  /** pedaço do endereço: /marketplaces/tiktok */
  slug: string;
  nome: string;
  /** "o TikTok Shop", "a Amazon" */
  artigo: "o" | "a";
  /** texto curto do selo nas listas */
  sigla: string;
  cor: string;
  corBorda: string;
  corTexto: string;
  icone: "tiktok";
  /** Central do vendedor */
  painel: string;
  linkPedido: (id: string) => string;
  linkDevolucao?: (id: string) => string;
  /** nomes dos campos do app (o que o marketplace chama de client id e segredo) */
  credenciais: { id: string; idAjuda: string; segredo: string; extra?: { campo: string; rotulo: string; ajuda: string; obrigatorio?: boolean } };
  /** o que a API pública do marketplace deixa fazer */
  recursos: { publicar: boolean; avaliacoes: boolean; chat: boolean; devolucoes: boolean; promocoes: boolean; repasseApi: boolean; visitas: boolean };
  faixasPadrao: FaixaTarifa[];
  faixasAjuda: string;
  diasLiberacaoPadrao: number;
  /** o que fica de fora, explicado na tela de configuração */
  limitacoes: string[];
};

export const CANAIS: Record<CanalMotor, InfoCanal> = {
  TIKTOK: {
    canal: "TIKTOK", slug: "tiktok", nome: "TikTok Shop", artigo: "o", sigla: "TT", cor: "#000000", corBorda: "#25f4ee", corTexto: "#ffffff", icone: "tiktok",
    painel: "https://seller-br.tiktok.com",
    linkPedido: (id) => `https://seller-br.tiktok.com/order/detail?order_no=${encodeURIComponent(id)}`,
    linkDevolucao: (id) => `https://seller-br.tiktok.com/order/aftersale?keyword=${encodeURIComponent(id)}`,
    credenciais: {
      id: "App Key", idAjuda: "Partner Center › App & Service › seu app › App credentials", segredo: "App Secret",
      extra: { campo: "servicoId", rotulo: "Service ID", ajuda: "número do app (aparece no link de autorização: …/open/authorize?service_id=…)", obrigatorio: true },
    },
    recursos: { publicar: true, avaliacoes: false, chat: true, devolucoes: true, promocoes: true, repasseApi: true, visitas: false },
    // 15/07/2026: abaixo de R$ 50, 10% + R$ 4 por item; de R$ 50 para cima, 6% + R$ 6. Somado aos 6% do Programa de
    // Taxa de Envio (inscrição automática no Brasil, teto de R$ 50 por item). Editável na configuração.
    faixasPadrao: [{ de: 0, pct: 16, fixa: 4 }, { de: 50, pct: 12, fixa: 6 }],
    faixasAjuda: "Tabela de 15/07/2026: abaixo de R$ 50, 10% + R$ 4 por item; a partir de R$ 50, 6% + R$ 6. Os 6% do Programa de Taxa de Envio já estão somados no %. Se você saiu do programa, tire os 6%.",
    diasLiberacaoPadrao: 15,
    limitacoes: [
      "Avaliações dos compradores: a API do TikTok Shop não dá acesso. Veja e responda no Seller Center.",
      "Visitas dos anúncios: a API não informa. A análise de ganhando/perdendo usa as vendas e a margem.",
      "Chat: o app precisa da permissão Customer Service no Partner Center; sem ela, a aba Chat mostra o aviso.",
      "Afiliados e lives: a comissão de afiliado vem descontada no repasse (entra nas tarifas do pedido), mas não é gerenciada daqui.",
    ],
  },
};

export const LISTA_CANAIS = Object.values(CANAIS);
export const canalPorSlug = (slug: string) => LISTA_CANAIS.find((c) => c.slug === slug) ?? null;
export const infoCanal = (canal: string) => (CANAIS as Record<string, InfoCanal>)[canal] ?? null;
export const ehCanalMotor = (canal: string): canal is CanalMotor => canal in CANAIS;

/** "do TikTok Shop", "da Amazon" */
export const doCanal = (c: InfoCanal) => `${c.artigo === "o" ? "do" : "da"} ${c.nome}`;
/** "no TikTok Shop", "na Amazon" */
export const noCanal = (c: InfoCanal) => `${c.artigo === "o" ? "no" : "na"} ${c.nome}`;
/** "O TikTok Shop", "A Amazon" */
export const oCanal = (c: InfoCanal) => `${c.artigo === "o" ? "O" : "A"} ${c.nome}`;

/** Atalhos do topo das telas de um canal. */
export function atalhos(c: InfoCanal) {
  const b = `/marketplaces/${c.slug}`;
  return [
    { href: `/marketplaces?canal=${c.canal}`, rotulo: "Pedidos", icone: "gerenciar" },
    { href: `${b}/anuncios`, rotulo: "Anúncios", icone: "etiqueta" },
    ...(c.recursos.publicar ? [{ href: `${b}/publicar`, rotulo: "Publicar", icone: "mais" }] : []),
    { href: `${b}/custos`, rotulo: "Calculadora", icone: "caixa" },
    { href: `${b}/atendimento`, rotulo: "Atendimento", icone: "atendimento" },
    ...(c.recursos.promocoes ? [{ href: `${b}/promocoes`, rotulo: "Promoções", icone: "percentual" }] : []),
    { href: b, rotulo: "Configuração", icone: "configuracoes" },
  ] as const;
}

// ---------- tarifa e custos (conta pura: a calculadora da tela refaz enquanto a pessoa digita)

const arred = (v: number) => Math.round(v * 100) / 100;

/** Lê as faixas salvas (JSON) ou devolve as padrão do canal. Faixas inválidas são ignoradas. */
export function faixasDe(j: unknown, padrao: FaixaTarifa[]): FaixaTarifa[] {
  const l = Array.isArray(j) ? (j as FaixaTarifa[]).filter((f) => Number.isFinite(Number(f?.de)) && Number.isFinite(Number(f?.pct)) && Number.isFinite(Number(f?.fixa))) : [];
  return (l.length ? l.map((f) => ({ de: Number(f.de), pct: Number(f.pct), fixa: Number(f.fixa) })) : padrao).sort((a, b) => a.de - b.de);
}

/** Texto das faixas para o campo da tela: uma por linha, "a partir de; %; taxa fixa". */
export const faixasTexto = (l: FaixaTarifa[]) => l.map((f) => `${f.de.toFixed(2).replace(".", ",")}; ${String(f.pct).replace(".", ",")}; ${f.fixa.toFixed(2).replace(".", ",")}`).join("\n");

/** Tarifa de um preço (por unidade). `extra` = taxa a mais por item da configuração. */
export function tarifaFaixa(preco: number, faixas: FaixaTarifa[], extra = 0): { pct: number; fixa: number; total: number } {
  const ord = [...faixas].sort((a, b) => a.de - b.de);
  const f = ord.filter((x) => preco >= x.de).pop() ?? ord[0] ?? { de: 0, pct: 0, fixa: 0 };
  const fixa = arred(f.fixa + extra);
  return { pct: f.pct, fixa, total: arred((preco * f.pct) / 100 + fixa) };
}

export type ParamCanal = { custo: number; impostoPct: number; embalagem: number; outrosPct: number; faixas: FaixaTarifa[]; extra?: number; ads?: number };

/** Quadro de custos de um preço no canal: comissão da faixa + taxa fixa por item. */
export function custosCanal(preco: number, p: ParamCanal): Custos & { tarifaPct: number; tarifaFixa: number } {
  const t = tarifaFaixa(preco, p.faixas, p.extra ?? 0);
  return { ...calcularCustos({ preco, custo: p.custo, tarifaPct: t.pct, tarifaFixa: t.fixa, frete: 0, impostoPct: p.impostoPct, embalagem: p.embalagem, outrosPct: p.outrosPct, ads: p.ads }), tarifaPct: t.pct, tarifaFixa: t.fixa };
}

/** Preço para chegar na margem pedida (lucro ÷ preço), conferindo a faixa do preço achado. Arredonda para ,90 para cima. */
export function precoParaMargemCanal(margemPct: number, p: ParamCanal): { preco: number; custos: ReturnType<typeof custosCanal> } | null {
  let preco = Math.max(1, p.custo * 2 || 10);
  for (let i = 0; i < 10; i++) {
    const t = tarifaFaixa(preco, p.faixas, p.extra ?? 0);
    const varPct = (t.pct + p.impostoPct + p.outrosPct + margemPct) / 100;
    if (varPct >= 0.95) return null;
    const novo = arred((p.custo + t.fixa + p.embalagem + (p.ads ?? 0)) / (1 - varPct));
    if (Math.abs(novo - preco) < 0.01) break;
    preco = novo;
  }
  let bonito = Math.floor(preco) + 0.9 >= preco ? Math.floor(preco) + 0.9 : Math.floor(preco) + 1.9;
  for (let i = 0; i < 40 && custosCanal(bonito, p).margemPct < margemPct; i++) bonito += 1;
  return { preco: arred(bonito), custos: custosCanal(arred(bonito), p) };
}

// ---------- situações (as telas mostram em português)

export const STATUS_DEVOLUCAO: Record<string, string> = {
  // TikTok Shop (return_status / cancel_status)
  RETURN_OR_REFUND_REQUEST_PENDING: "Pedida pelo comprador", REFUND_OR_RETURN_REQUEST_REJECT: "Recusada por você", AWAITING_BUYER_SHIP: "Aguardando o comprador enviar",
  BUYER_SHIPPED_ITEM: "Comprador enviou o produto", REJECT_RECEIVE_PACKAGE: "Recebimento recusado", RETURN_OR_REFUND_REQUEST_SUCCESS: "Aceita (reembolso)",
  RETURN_OR_REFUND_REQUEST_CANCEL: "Cancelada pelo comprador", RETURN_OR_REFUND_REQUEST_COMPLETE: "Reembolso concluído", AWAITING_BUYER_RESPONSE: "Aguardando o comprador",
  CANCELLATION_REQUEST_PENDING: "Cancelamento pedido", CANCELLATION_REQUEST_SUCCESS: "Cancelamento aceito", CANCELLATION_REQUEST_CANCEL: "Cancelamento desistido",
  CANCELLATION_REQUEST_COMPLETE: "Cancelamento concluído", CANCELLATION_REQUEST_REJECT: "Cancelamento recusado",
};
export const statusDevolucao = (s: string) => STATUS_DEVOLUCAO[s] ?? s;
