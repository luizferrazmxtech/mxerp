// Loja de veículos: financeiras, vistoria do usado e negociações. Só tipos, tabelas e contas: sem banco, para as
// telas do navegador usarem o mesmo cálculo que o servidor grava.

const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

// ---------- tabela de valor: à vista x parcelado

export const USOS_VALOR = [
  { valor: "", nome: "Geral (sem distinção)" },
  { valor: "AVISTA", nome: "À vista (Pix, débito e dinheiro)" },
  { valor: "PARCELADO", nome: "Parcelado (cartão parcelado e financiamento)" },
] as const;
export const nomeUsoValor = (u: string | null | undefined) => (u === "AVISTA" ? "À vista" : u === "PARCELADO" ? "Parcelado" : "");

// ---------- financeiras

export type RetornoFinanceira = { codigo: string; percentual: number };
/** Chave do coeficiente na tabela da financeira: retorno e prazo. */
export const chaveCoef = (retorno: string, prazo: number) => `${retorno}|${prazo}`;
export const RETORNOS_PADRAO = ["R0", "R1", "R2", "R3", "R4", "R5", "R6"];
export const PRAZOS_PADRAO = [12, 24, 36, 48, 60];

export type TabelaFinanceira = { id: string; nome: string; retornos: RetornoFinanceira[]; prazos: number[]; coeficientes: Record<string, number> };

/** Lê os retornos gravados (JSON) sem confiar no formato. */
export function lerRetornos(j: unknown): RetornoFinanceira[] {
  if (!Array.isArray(j)) return [];
  return j.map((x) => ({ codigo: String((x as RetornoFinanceira)?.codigo ?? "").trim().toUpperCase(), percentual: Number((x as RetornoFinanceira)?.percentual) || 0 })).filter((x) => x.codigo);
}
export function lerCoeficientes(j: unknown): Record<string, number> {
  const o: Record<string, number> = {};
  if (j && typeof j === "object" && !Array.isArray(j)) for (const [k, v] of Object.entries(j as Record<string, unknown>)) { const n = Number(v); if (n > 0) o[k] = n; }
  return o;
}

/**
 * Conta do financiamento: a parcela do cliente é o valor financiado vezes o coeficiente do plano (retorno + prazo) e o
 * retorno da loja é o percentual do retorno sobre o valor financiado. O que entra para a loja é o valor financiado
 * (pago pela financeira) mais o retorno.
 */
export function calcularFinanciamento(valorFinanciado: number, coeficiente: number | null | undefined, retornoPerc: number | null | undefined, prazo: number | null | undefined) {
  const parcela = coeficiente ? r2(valorFinanciado * coeficiente) : null;
  const valorRetorno = r2(valorFinanciado * (Number(retornoPerc) || 0) / 100);
  const totalCliente = parcela != null && prazo ? r2(parcela * prazo) : null;
  return { parcela, valorRetorno, totalCliente, juros: totalCliente != null ? r2(totalCliente - valorFinanciado) : null, entraNaLoja: r2(valorFinanciado + valorRetorno) };
}

// ---------- pagamentos da proposta

export const TIPOS_PAGAMENTO = [
  { valor: "TROCA", nome: "Usado na troca", icone: "veiculo" },
  { valor: "FINANCIAMENTO", nome: "Financiamento", icone: "financeiro" },
  { valor: "DINHEIRO", nome: "Dinheiro", icone: "dinheiro" },
  { valor: "PIX", nome: "Pix", icone: "urgente" },
  { valor: "TRANSFERENCIA", nome: "Transferência bancária", icone: "conciliacao" },
  { valor: "CARTAO_DEBITO", nome: "Cartão de débito", icone: "cartao" },
  { valor: "CARTAO_CREDITO", nome: "Cartão de crédito", icone: "cartao" },
  { valor: "CONSORCIO", nome: "Carta de consórcio", icone: "notas" },
  { valor: "CHEQUE", nome: "Cheque", icone: "notas" },
  { valor: "OUTRO", nome: "Outro", icone: "mais" },
] as const;
export type TipoPagamento = (typeof TIPOS_PAGAMENTO)[number]["valor"];
export const nomePagamento = (t: string) => TIPOS_PAGAMENTO.find((x) => x.valor === t)?.nome ?? t;
/** Formas que pagam o preço à vista (as demais usam a tabela parcelada). */
export const PAGAMENTOS_A_VISTA = new Set<string>(["DINHEIRO", "PIX", "TRANSFERENCIA", "CARTAO_DEBITO"]);

export type PagamentoProposta = {
  tipo: string; valor: string; observacao?: string;
  vistoriaId?: string;
  financeiraId?: string; retorno?: string; prazo?: string; coeficiente?: string;
  vezes?: string;
};

export type DadosNegociacao = {
  produtoId: string; clienteId: string; interessado: string; telefone: string; vendedorId: string;
  tabela: "AVISTA" | "PARCELADO"; valorProposta: string; validade: string; observacoes: string;
  pagamentos: PagamentoProposta[];
};

export const SITUACOES_NEGOCIACAO = [
  { valor: "RASCUNHO", nome: "Rascunho", classe: "border-slate-300 bg-slate-100 text-slate-600" },
  { valor: "ANALISE", nome: "Em análise", classe: "border-amber-300 bg-amber-50 text-amber-700" },
  { valor: "CONTRAPROPOSTA", nome: "Contraproposta", classe: "border-violet-300 bg-violet-50 text-violet-700" },
  { valor: "APROVADA", nome: "Aprovada", classe: "border-emerald-300 bg-emerald-50 text-emerald-700" },
  { valor: "RECUSADA", nome: "Recusada", classe: "border-red-300 bg-red-50 text-red-700" },
  { valor: "VENDIDA", nome: "Vendida", classe: "border-sky-300 bg-sky-50 text-sky-700" },
  { valor: "CANCELADA", nome: "Cancelada", classe: "border-slate-300 bg-white text-slate-400" },
] as const;
export const situacaoNegociacao = (s: string) => SITUACOES_NEGOCIACAO.find((x) => x.valor === s) ?? SITUACOES_NEGOCIACAO[0];
/** Situações em que o vendedor ainda pode mudar a proposta. */
export const NEGOCIACAO_EDITAVEL = new Set(["RASCUNHO", "ANALISE", "CONTRAPROPOSTA"]);

// ---------- vistoria do usado

export const ESTADOS_VISTORIA = [
  { valor: "OK", nome: "OK", classe: "border-emerald-500 bg-emerald-500 text-white", peso: 1 },
  { valor: "ATENCAO", nome: "Atenção", classe: "border-amber-500 bg-amber-500 text-white", peso: 0.5 },
  { valor: "PROBLEMA", nome: "Problema", classe: "border-red-600 bg-red-600 text-white", peso: 0 },
  { valor: "NA", nome: "Não tem", classe: "border-slate-400 bg-slate-400 text-white", peso: null },
] as const;
export type EstadoVistoria = (typeof ESTADOS_VISTORIA)[number]["valor"] | "";

/** Itens da vistoria, por grupo. A chave fica gravada: mudar o texto não perde o que já foi marcado. */
export const GRUPOS_VISTORIA: { grupo: string; icone: string; itens: { chave: string; nome: string; dica?: string }[] }[] = [
  { grupo: "Documentação e histórico", icone: "notas", itens: [
    { chave: "doc_crlv", nome: "Documento (CRLV) em dia e no nome do vendedor" },
    { chave: "doc_ipva", nome: "IPVA e licenciamento pagos" },
    { chave: "doc_multas", nome: "Sem multas pendentes" },
    { chave: "doc_gravame", nome: "Sem financiamento em aberto (gravame) ou restrição" },
    { chave: "doc_sinistro", nome: "Sem registro de sinistro, leilão ou recuperado de roubo" },
    { chave: "doc_recall", nome: "Recall atendido" },
    { chave: "doc_manual", nome: "Manual, chave reserva e revisões carimbadas" },
  ] },
  { grupo: "Estrutura", icone: "alerta", itens: [
    { chave: "est_longarinas", nome: "Longarinas, colunas e caixas de roda", dica: "sinais de batida ou solda" },
    { chave: "est_assoalho", nome: "Assoalho e porta-malas", dica: "ferrugem, enchente" },
    { chave: "est_alinhamento", nome: "Alinhamento de portas, capô e tampa traseira" },
  ] },
  { grupo: "Exterior", icone: "veiculo", itens: [
    { chave: "ext_lataria", nome: "Lataria", dica: "amassados e riscos" },
    { chave: "ext_pintura", nome: "Pintura", dica: "repintura, diferença de tom" },
    { chave: "ext_parachoques", nome: "Para-choques e grades" },
    { chave: "ext_vidros", nome: "Para-brisa e vidros" },
    { chave: "ext_farois", nome: "Faróis e lanternas" },
    { chave: "ext_retrovisores", nome: "Retrovisores" },
    { chave: "ext_rodas", nome: "Rodas e calotas" },
    { chave: "ext_pneus", nome: "Pneus e estepe", dica: "desgaste e ano de fabricação" },
  ] },
  { grupo: "Interior", icone: "pessoa", itens: [
    { chave: "int_bancos", nome: "Bancos e estofamento" },
    { chave: "int_painel", nome: "Painel e instrumentos" },
    { chave: "int_forros", nome: "Forros, carpetes e teto" },
    { chave: "int_ar", nome: "Ar-condicionado" },
    { chave: "int_multimidia", nome: "Som e multimídia" },
    { chave: "int_eletricos", nome: "Vidros, travas e retrovisores elétricos" },
    { chave: "int_cintos", nome: "Cintos de segurança e airbags" },
  ] },
  { grupo: "Mecânica", icone: "servicos", itens: [
    { chave: "mec_motor", nome: "Motor", dica: "ruídos, fumaça, vazamentos" },
    { chave: "mec_cambio", nome: "Câmbio e embreagem" },
    { chave: "mec_suspensao", nome: "Suspensão" },
    { chave: "mec_freios", nome: "Freios" },
    { chave: "mec_direcao", nome: "Direção" },
    { chave: "mec_arrefecimento", nome: "Arrefecimento (radiador, mangueiras)" },
    { chave: "mec_escapamento", nome: "Escapamento" },
  ] },
  { grupo: "Elétrica", icone: "urgente", itens: [
    { chave: "ele_bateria", nome: "Bateria e partida" },
    { chave: "ele_luzes_painel", nome: "Luzes de alerta no painel", dica: "injeção, ABS, airbag" },
    { chave: "ele_geral", nome: "Iluminação e parte elétrica geral" },
  ] },
];
export const ITENS_VISTORIA = GRUPOS_VISTORIA.flatMap((g) => g.itens);

export type ItemVistoria = { chave: string; estado: EstadoVistoria; obs: string; custo: string };
export type ItemVistoriaGravado = { chave: string; estado: string; obs?: string; custo?: number };

export function lerItensVistoria(j: unknown): ItemVistoriaGravado[] {
  if (!Array.isArray(j)) return [];
  return j.map((x) => x as ItemVistoriaGravado).filter((x) => x && typeof x.chave === "string")
    .map((x) => ({ chave: x.chave, estado: String(x.estado ?? ""), obs: x.obs ? String(x.obs) : undefined, custo: Number(x.custo) || undefined }));
}

/** Resumo da vistoria: quantos itens em cada estado, o custo dos reparos e uma nota de 0 a 10 dos itens avaliados. */
export function resumoVistoria(itens: { estado: string; custo?: number | string | null }[]) {
  const n = { OK: 0, ATENCAO: 0, PROBLEMA: 0, NA: 0, avaliados: 0 };
  let pontos = 0, reparos = 0;
  for (const i of itens) {
    const e = ESTADOS_VISTORIA.find((x) => x.valor === i.estado);
    if (!e) continue;
    n[e.valor]++;
    if (e.peso != null) { n.avaliados++; pontos += e.peso; }
    const c = typeof i.custo === "string" ? Number(i.custo.replace(/\./g, "").replace(",", ".")) : Number(i.custo);
    if (c > 0) reparos += c;
  }
  return { ...n, total: ITENS_VISTORIA.length, reparos: r2(reparos), nota: n.avaliados ? Math.round((pontos / n.avaliados) * 100) / 10 : null };
}

export type DadosVistoria = {
  clienteId: string; proprietario: string; telefone: string; data: string; tipo: string;
  marca: string; modelo: string; versao: string; anoFabricacao: string; anoModelo: string; placa: string; chassi: string; renavam: string;
  cor: string; combustivel: string; cambio: string; km: string;
  itens: ItemVistoria[];
  codigoFipe: string; valorFipe: string; valorPretendido: string; valorAvaliado: string; observacoes: string; concluida: boolean;
};

export const SITUACOES_VISTORIA = [
  { valor: "ABERTA", nome: "Em avaliação", classe: "border-amber-300 bg-amber-50 text-amber-700" },
  { valor: "CONCLUIDA", nome: "Concluída", classe: "border-emerald-300 bg-emerald-50 text-emerald-700" },
  { valor: "CANCELADA", nome: "Cancelada", classe: "border-slate-300 bg-white text-slate-400" },
] as const;
export const situacaoVistoria = (s: string) => SITUACOES_VISTORIA.find((x) => x.valor === s) ?? SITUACOES_VISTORIA[0];
