/**
 * Marketplaces do "motor" (TikTok Shop, Amazon, Magalu, Shein e os próximos). Tudo o que as telas ("use client")
 * também usam fica aqui, sem prisma: nome, cores do selo, links, o que a API de cada um permite e a conta da tarifa.
 *
 * O Mercado Livre e a Shopee têm código próprio (mercadolivre.ts, shopee.ts); os canais daqui usam o mesmo motor
 * (motor/motor.ts) e só mudam o "adaptador" que fala com a API de cada marketplace.
 */
import { calcularCustos, type Custos } from "../custosCalc";

export type CanalMotor = "TIKTOK" | "AMAZON" | "MAGALU" | "SHEIN";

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
  icone: "tiktok" | "amazon" | "magalu" | "shein";
  /** Central do vendedor */
  painel: string;
  linkPedido: (id: string) => string;
  linkDevolucao?: (id: string) => string;
  /** nomes dos campos do app (o que o marketplace chama de client id e segredo) */
  credenciais: { id: string; idAjuda: string; segredo: string; extra?: { campo: string; rotulo: string; ajuda: string; obrigatorio?: boolean } };
  /** o que a API pública do marketplace deixa fazer */
  recursos: {
    publicar: boolean; avaliacoes: boolean; chat: boolean; devolucoes: boolean; promocoes: boolean; repasseApi: boolean; visitas: boolean; webhook: boolean;
    /** perguntas dos compradores nos anúncios (ficam na mesma aba das avaliações, sem nota) */
    perguntas?: boolean;
  };
  /** o MXERP se inscreve nos avisos sozinho ao conectar (não precisa cadastrar o endereço no app) */
  webhookAutomatico?: boolean;
  /** explicação da aba Chat (como a conversa funciona neste marketplace) */
  chatAjuda?: string;
  /** o marketplace não sugere categoria (só busca por nome): o lote não publica sozinho, só pelo Revisar */
  categoriaPorBusca?: boolean;
  /** como a loja é conectada: pelo link de autorização com volta para o ERP (padrão) ou colando um token gerado na central */
  conexao?: { passo1: string; passo2: string; exemplo: string; botao: string; semRedirect?: boolean };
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
    recursos: { publicar: true, avaliacoes: false, chat: true, devolucoes: true, promocoes: true, repasseApi: true, visitas: false, webhook: true },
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
  AMAZON: {
    canal: "AMAZON", slug: "amazon", nome: "Amazon", artigo: "a", sigla: "AMZ", cor: "#232f3e", corBorda: "#ff9900", corTexto: "#ff9900", icone: "amazon",
    painel: "https://sellercentral.amazon.com.br",
    linkPedido: (id) => `https://sellercentral.amazon.com.br/orders-v3/order/${encodeURIComponent(id)}`,
    credenciais: {
      id: "Client ID (LWA)", idAjuda: "Seller Central › Apps e serviços › Desenvolver apps › seu app › Exibir credenciais", segredo: "Client Secret (LWA)",
      extra: { campo: "sellerId", rotulo: "ID do vendedor (Merchant Token)", ajuda: "Seller Central › Configurações › Informações da conta › Seu token de comerciante", obrigatorio: true },
    },
    recursos: { publicar: true, avaliacoes: false, chat: false, devolucoes: true, promocoes: true, repasseApi: true, visitas: true, webhook: false },
    conexao: {
      passo1: "Clique no botão: abre a página de apps da Seller Central. No seu app, clique em Autorizar app e copie o token de atualização (começa com Atzr|).",
      passo2: "Cole aqui o token de atualização (Atzr|…) gerado em Autorizar app.", exemplo: "Atzr|…", botao: "Abrir a Seller Central", semRedirect: true,
    },
    // Comissão da Amazon Brasil varia por categoria (10% a 15%, mínimo R$ 1 por item); plano Profissional sem taxa por
    // item. Padrão 12%: ajuste pela categoria dos seus produtos. Frete do DBA/FBA vem descontado no repasse.
    faixasPadrao: [{ de: 0, pct: 12, fixa: 0 }],
    faixasAjuda: "A comissão da Amazon depende da categoria (10% a 15%, mínimo de R$ 1 por item). O padrão é 12%: troque pela da categoria dos seus produtos. No plano Individual, ponha R$ 2 de taxa fixa. Frete do DBA/FBA vem descontado no repasse e aparece no lucro do pedido.",
    diasLiberacaoPadrao: 21,
    categoriaPorBusca: true,
    limitacoes: [
      "Publicar: se o EAN do produto já existe na Amazon, o MXERP cria só a sua oferta nesse anúncio. Produto próprio sem EAN (ex.: impressão 3D) exige antes a isenção de GTIN ou o Registro de Marca na Seller Central; depois a tela pede o tipo de produto e os campos obrigatórios dele. Precisa de marca (campo extra \"Marca\"), foto e peso; as fotos vão por um link protegido do ERP.",
      "Mensagens com o comprador: a API só deixa mandar modelos fixos da Amazon. Responda pela Central de mensagens da Seller Central.",
      "Avaliações: a Amazon não tem API para ler ou responder avaliações. Veja na Seller Central.",
      "Devoluções: vêm do relatório de devoluções (pedidos enviados por você), com um dia de atraso, e o app precisa do papel restrito \"Envio direto ao consumidor\". Aprovar a devolução é na Seller Central; aqui você confirma o lançamento da devolução na venda. Devoluções FBA aparecem descontadas no repasse.",
      "Visitas: vêm do relatório de vendas e tráfego, com um dia de atraso, e só para marca registrada (papel Brand Analytics no app). Sem o papel, a análise usa só as vendas.",
      "Avisos na hora: a Amazon só avisa por fila da AWS; o MXERP busca pedidos e repasses de hora em hora.",
      "Pausar anúncio: a Amazon não tem pausa. O MXERP tira a oferta (o anúncio fica sem preço, sem vender) e devolve o preço ao reativar.",
      "Pedidos FBA (estoque no centro da Amazon) também viram venda e baixam o estoque do MXERP, e o estoque de anúncio FBA não é enviado daqui.",
      "Nome e endereço do comprador só vêm se o app tiver o papel de dados restritos (PII); sem ele, a venda vai para o cliente \"Comprador Amazon\".",
    ],
  },
  MAGALU: {
    canal: "MAGALU", slug: "magalu", nome: "Magalu", artigo: "a", sigla: "MGL", cor: "#0086ff", corBorda: "#0086ff", corTexto: "#ffffff", icone: "magalu",
    painel: "https://seller.magalu.com",
    linkPedido: (id) => `https://seller.magalu.com/pedidos?search=${encodeURIComponent(id)}`,
    credenciais: {
      id: "Client ID", idAjuda: "ID Magalu › Developers › seu app (client) › Client ID", segredo: "Client Secret",
      extra: { campo: "escopos", rotulo: "Escopos do app (opcional)", ajuda: "deixe em branco para usar os do MXERP; preencha só se o app foi criado com outros escopos (separados por espaço)" },
    },
    recursos: { publicar: true, avaliacoes: false, perguntas: true, chat: true, devolucoes: true, promocoes: true, repasseApi: true, visitas: false, webhook: true },
    webhookAutomatico: true,
    chatAjuda: "Na Magalu a conversa com o comprador acontece dentro de um atendimento (protocolo do SAC) aberto por ele. O pedido aparece aqui com mensagem não lida quando um atendimento está esperando você, e a sua mensagem vai para o atendimento aberto desse pedido. Sem atendimento aberto, a Magalu não deixa mandar mensagem.",
    // Comissão do Magalu varia por categoria e contrato (em média 14,8% a 16%) + R$ 5 por item a partir de R$ 10.
    // Ajuste pela tabela do seu contrato (Portal do Seller › Financeiro).
    faixasPadrao: [{ de: 0, pct: 16, fixa: 0 }, { de: 10, pct: 16, fixa: 5 }],
    faixasAjuda: "A comissão do Magalu depende da categoria e do seu contrato (em média 14,8% a 16%), mais R$ 5 por item vendido a partir de R$ 10. Confira no Portal do Seller › Financeiro e ajuste aqui. Frete cobrado do vendedor vem descontado no repasse.",
    diasLiberacaoPadrao: 30,
    categoriaPorBusca: true,
    limitacoes: [
      "Publicar: o Magalu não sugere categoria; o MXERP procura pelas palavras do título e você escolhe. O produto precisa de marca (campo extra \"Marca\"), foto, peso e, de preferência, medidas e EAN. As fotos vão por um link protegido do ERP. O anúncio novo passa pela análise do Magalu antes de aparecer.",
      "Chat: a Magalu só deixa conversar dentro de um atendimento (SAC) aberto pelo comprador; não dá para começar uma conversa pelo pedido.",
      "Devoluções: vêm dos atendimentos de troca/devolução e cancelamento. Aprovar, recusar e agendar a coleta é no Portal do Seller; quando a Magalu autoriza o reembolso, a confirmação da devolução da venda aparece aqui.",
      "Data do depósito: a Magalu não informa. O MXERP baixa a conta quando todas as transações do pedido ficam pagas ao vendedor, na data da última transação.",
      "Avisos na hora: o MXERP se inscreve sozinho ao conectar (pedidos, entregas, atendimentos e perguntas), só com endereço https. Repasses continuam na busca de hora em hora.",
      "Avaliações dos compradores e visitas dos anúncios: a API da Magalu não informa.",
    ],
  },
  SHEIN: {
    canal: "SHEIN", slug: "shein", nome: "Shein", artigo: "a", sigla: "SHN", cor: "#000000", corBorda: "#000000", corTexto: "#ffffff", icone: "shein",
    painel: "https://sellerhub.shein.com",
    linkPedido: (id) => `https://sellerhub.shein.com/#/order/list?orderNo=${encodeURIComponent(id)}`,
    credenciais: { id: "App ID", idAjuda: "SHEIN Open Platform › Aplicativos › seu app › App ID", segredo: "App Secret Key" },
    recursos: { publicar: true, avaliacoes: false, chat: false, devolucoes: true, promocoes: false, repasseApi: true, visitas: false, webhook: false },
    // Comissão da Shein para vendedores brasileiros: 16% (desde 2024). O pedido também traz a comissão e a taxa de
    // serviço reais, que entram na tarifa da venda; a faixa daqui serve para a calculadora e a análise.
    faixasPadrao: [{ de: 0, pct: 16, fixa: 0 }],
    faixasAjuda: "A Shein cobra 16% de comissão dos vendedores brasileiros (desde 2024), mais a taxa de serviço do envio quando houver. Confira no Seller Hub › Finanças e ajuste aqui. A tarifa de cada venda vem do repasse real.",
    diasLiberacaoPadrao: 30,
    categoriaPorBusca: true,
    limitacoes: [
      "Publicar: o MXERP procura a categoria pelas palavras do título e você escolhe; depois a tela pede a variação principal (ex.: cor) e os campos obrigatórios da categoria. A Shein exige foto quadrada (1:1, de 900 a 2200 px) ou 1340×1785 px, até 3 MB, e o produto passa pela análise da Shein antes de aparecer. As fotos vão por um link protegido do ERP.",
      "Comprador: a Shein não informa nome nem CPF do comprador nos pedidos; a venda vai para o cliente \"Comprador Shein\".",
      "Chat e avaliações: a API da Shein não tem.",
      "Devoluções: vêm dos pedidos de pós-venda (troca, reembolso, devolução). Aprovar ou recusar é no Seller Hub; aqui você confirma o lançamento da devolução na venda.",
      "Avisos na hora: a Shein manda os avisos cifrados e a parte pública da documentação não explica como abrir; o MXERP busca pedidos e repasses de hora em hora.",
      "Promoções: a Shein trabalha com inscrição nas campanhas dela (a API tem); ainda não está no MXERP.",
      "Visitas dos anúncios: a API não informa.",
    ],
    conexao: {
      passo1: "Clique no botão: abre a página de autorização da Shein. Entre com a conta do Seller Hub e autorize o app; a Shein volta para o ERP sozinha.",
      passo2: "Se a volta não acontecer, cole aqui o endereço completo da página final (tem tempToken=…).", exemplo: "https://…?tempToken=…&state=…", botao: "Autorizar na Shein",
    },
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
    ...(c.recursos.chat || c.recursos.devolucoes || c.recursos.avaliacoes || c.recursos.perguntas ? [{ href: `${b}/atendimento`, rotulo: "Atendimento", icone: "atendimento" }] : []),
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

/** situação do pós-venda da Shein (aftersalesOrderSubStatus) */
const SHEIN_POS_VENDA: Record<number, string> = {
  1: "Esperando você", 2: "Em análise na Shein", 3: "Esperando o comprador escolher", 4: "Esperando o comprador devolver", 5: "Esperando entrega na transportadora",
  6: "Devolução entregue", 7: "Problema na devolução (análise da Shein)", 8: "Esperando passar pelo armazém da Shein", 9: "Reembolso aceito", 10: "Em disputa",
  11: "Encerrado", 12: "Concluído", 13: "Cancelado", 14: "Esperando reenvio", 15: "Esperando você enviar a etiqueta", 16: "Esperando resposta do comprador",
};

export const STATUS_DEVOLUCAO: Record<string, string> = {
  // TikTok Shop (return_status / cancel_status)
  RETURN_OR_REFUND_REQUEST_PENDING: "Pedida pelo comprador", REFUND_OR_RETURN_REQUEST_REJECT: "Recusada por você", AWAITING_BUYER_SHIP: "Aguardando o comprador enviar",
  BUYER_SHIPPED_ITEM: "Comprador enviou o produto", REJECT_RECEIVE_PACKAGE: "Recebimento recusado", RETURN_OR_REFUND_REQUEST_SUCCESS: "Aceita (reembolso)",
  RETURN_OR_REFUND_REQUEST_CANCEL: "Cancelada pelo comprador", RETURN_OR_REFUND_REQUEST_COMPLETE: "Reembolso concluído", AWAITING_BUYER_RESPONSE: "Aguardando o comprador",
  CANCELLATION_REQUEST_PENDING: "Cancelamento pedido", CANCELLATION_REQUEST_SUCCESS: "Cancelamento aceito", CANCELLATION_REQUEST_CANCEL: "Cancelamento desistido",
  CANCELLATION_REQUEST_COMPLETE: "Cancelamento concluído", CANCELLATION_REQUEST_REJECT: "Cancelamento recusado",
  // Magalu (status do atendimento/SAC)
  waiting_seller: "Esperando você", waiting_customer: "Esperando o comprador", waiting_marketplace: "Com a Magalu", waiting_return_info: "Esperando dados da devolução",
  waiting_item_return: "Esperando o produto voltar", waiting_rating: "Esperando avaliação", waiting_banking_account: "Esperando conta do comprador",
  waiting_customer_complement: "Esperando o comprador", waiting_rating_complement: "Esperando avaliação", waiting_customer_close_ticket: "Esperando o comprador encerrar",
  refund_authorized: "Reembolso autorizado", validating_bank_account: "Conferindo conta do comprador", refund_denied: "Reembolso negado",
  waiting_seller_pickup: "Esperando você coletar", seller_already_pickedup: "Coletado por você", waiting_picked_up: "Esperando coleta", closed: "Encerrado",
  waiting_partner_receive_collected_product: "Produto coletado a caminho", reversal_made: "Estorno feito", waiting_pickup: "Esperando coleta",
  waiting_checklist: "Esperando conferência", waiting_pickup_schedule: "Esperando agendar a coleta", waiting_to_complete_the_checklist: "Esperando conferência",
  failed_to_identify_reverse: "Devolução não identificada", validating_return_invoice: "Conferindo nota de devolução", valid_return_invoice: "Nota de devolução válida",
  waiting_refund_release: "Reembolso em liberação", waiting_confirmation_collection_schedule: "Esperando confirmar a coleta", failed_collection_schedule: "Falha ao agendar a coleta",
};
export const statusDevolucao = (s: string) => STATUS_DEVOLUCAO[s] ?? (/^shein_\d+$/.test(s) ? SHEIN_POS_VENDA[Number(s.slice(6))] ?? s : s);
