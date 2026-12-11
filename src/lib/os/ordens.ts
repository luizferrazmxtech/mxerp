import { centroPorNome } from "@/lib/financeiro/plano";
import { Prisma, type EstoqueSituacao, type PapelUsuario, type PrioridadeOs, type SituacaoOs, type SituacaoOsConfig } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { entrada } from "@/lib/estoque/estoque";
import { localDaLoja } from "@/lib/estoque/entrada";
import { transicionarEstoque, type EstadoEstoque } from "@/lib/estoque/transicao";
import { cancelarRecebimentos } from "@/lib/financeiro/lancamentos";
import { taxaDaParcela } from "@/lib/financeiro/taxas";
import { cartao } from "@/lib/financeiro/taxasCartao";
import { liberarOrcamentos } from "@/lib/orcamentos/vinculos";
import { categoria, garantirPadroes, receitaDocumento } from "@/lib/financeiro/padroes";
import { LOJA_ATUAL, lojaAtualId, naLoja } from "@/lib/empresa/loja";
import { divisaoOs, empresaDosServicos, parteConclusao, reajustarValores, servicosPorParcela, valorServicos, type ParteOs } from "@/lib/os/faturamento";
import { chaveDoc, numeroEmUso, proximoDocLivre, subirSequencia } from "@/lib/sequencia";
import { parseDia, periodoDia } from "@/lib/datas";
import { descontoLinha, lerNumero, linhasProdutos, subtotalProduto, subtotalServico } from "@/lib/orcamentos/tipos";
import { produtoAvulsoId } from "@/lib/itens/avulso";
import { dataLocalSP, rotuloTipoAtendimento, totaisOs, type DadosOs } from "@/lib/os/tipos";
import { aposExcluirOs, aposMudarOs } from "@/lib/agenda/google";
import { estadoEstoque } from "@/lib/os/os";
import { resumoAlteracoes } from "@/lib/os/alteracoes";
import { trocarClienteDasContas } from "@/lib/financeiro/clienteDasContas";
import { cadaPalavra, contem, numeroPalavra } from "@/lib/busca/palavras";
import { daPessoa, type PessoasDaBusca } from "@/lib/busca/pessoas";

/**
 * Ordem de serviço completa (padrão Gestão Click). A situação configurável decide o estoque
 * (reservar, lançar ou não lançar), o financeiro (parcelas em contas a receber) e se preenche a data de saída.
 */

type Usuario = { id: string; nome: string; papel?: PapelUsuario };
export class OsError extends Error {}

const t = (s: string | undefined | null) => (s ?? "").trim() || null;
const n = (s: string) => lerNumero(s) ?? 0;
const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
const dia = (s: string) => (t(s) ? parseDia(s) : null);

export const estadoDe = (e: EstoqueSituacao): EstadoEstoque => (e === "LANCAR" ? "BAIXADO" : e === "RESERVAR" ? "RESERVADO" : "LIVRE");
/** A coluna antiga `situacao` continua sendo o "estado" usado pelo painel, notas e relatórios. */
export const enumDe = (s: Pick<SituacaoOsConfig, "estoque" | "financeiro" | "nome">): SituacaoOs =>
  s.estoque === "LANCAR" ? (s.financeiro ? "FATURADA" : "CONCLUIDA")
    : s.estoque === "RESERVAR" ? (/andamento/i.test(s.nome) ? "EM_ANDAMENTO" : "ABERTA")
    : /devolv/i.test(s.nome) ? "DEVOLVIDA_SEM_REPARO" : "CANCELADA";

export async function situacaoPadraoOs(tx: Tx | typeof prisma = prisma) {
  const s = (await tx.situacaoOsConfig.findFirst({ where: { padrao: true } })) ?? (await tx.situacaoOsConfig.findFirst({ orderBy: { ordem: "asc" } }));
  if (!s) throw new OsError("Cadastre ao menos uma situação de OS");
  return s;
}

export async function travar(tx: Tx, osId: string) {
  const [o] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "OrdemServico" WHERE id = ${osId} FOR NO KEY UPDATE`;
  if (!o) throw new OsError("OS não encontrada");
  return tx.ordemServico.findUniqueOrThrow({ where: { id: osId }, include: { situacaoCfg: true } });
}

const itensDoc = (tx: Tx, osId: string) => async () =>
  (await tx.osItemProduto.findMany({ where: { osId } })).map((i) => ({ id: i.id, produtoId: i.produtoId, quantidade: Number(i.quantidade), localId: i.localOrigemId }));

export const estadoAtual = (o: { situacao: SituacaoOs; situacaoCfg: SituacaoOsConfig | null }) => (o.situacaoCfg ? estadoDe(o.situacaoCfg.estoque) : estadoEstoque(o.situacao));

/** OS migrada já concluída no Gestão Click (sem movimento aqui): ao sair do "lançado", devolve as peças. */
async function estadoEfetivo(tx: Tx, osId: string, estado: EstadoEstoque, usuarioId?: string): Promise<EstadoEstoque> {
  if (estado !== "BAIXADO") return estado;
  const o = await tx.ordemServico.findUniqueOrThrow({ where: { id: osId }, select: { idLegado: true, numero: true, produtos: { select: { produtoId: true, quantidade: true, custoUnit: true, produto: { select: { controlaEstoque: true, localPadraoId: true } } } } } });
  if (!o.idLegado) return estado;
  if (await tx.movimentoEstoque.count({ where: { origemTipo: "OS", origemId: osId } })) return estado;
  for (const i of o.produtos) {
    if (!i.produto.controlaEstoque || !(Number(i.quantidade) > 0)) continue;
    const localId = await localDaLoja(tx, i.produto.localPadraoId); // volta para a loja, nunca para o carro
    await entrada(tx, { produtoId: i.produtoId, localId, quantidade: Number(i.quantidade), custoUnit: Number(i.custoUnit), origemTipo: "AJUSTE", origemId: osId, observacao: `OS ${o.numero} migrada do Gestão Click: peças voltam ao estoque`, usuarioId });
  }
  return "LIVRE";
}

type ParcelaFin = { numero: number; vencimento: Date; valor: Prisma.Decimal | number; formaPagamentoId: string | null; bandeira: string | null; vezes: number | null };

type OsDasContas = { id: string; numero: number; clienteId: string; empresaId: string | null; centroCusto: string | null; formaPagamentoId: string | null; saida: Date | null; entrada: Date };

/**
 * Lança uma parte da OS em contas a receber (pendentes): a conclusão (etapa nula) ou uma etapa do faturamento por
 * etapas. Com os serviços por outra empresa, cada parcela vira duas contas (peças na empresa da OS, serviços na outra).
 */
export async function lancarContas(tx: Tx, o: OsDasContas, parte: ParteOs, parcelas: ParcelaFin[], fora: string | null, etapa: { numero: number; rotulo: string } | null = null) {
  if (!(parte.total > 0) || !parcelas.length) return;
  const div = divisaoOs(parte);
  const comEtapa = etapa ? ` – ${etapa.rotulo}` : "";
  const osEtapa = etapa?.numero ?? null;
  if (!fora || !(div.servicos > 0)) {
    await garantirPadroes(tx);
    const centro = await centroPorNome(tx, o.centroCusto);
    const rec = await receitaDocumento(tx, parte.totalProdutos, parte.totalServicos);
    for (const p of parcelas) {
      const l = await tx.lancamento.create({
        data: {
          tipo: "RECEBER", descricao: parcelas.length > 1 ? `OS de nº ${o.numero}${comEtapa} (${p.numero}/${parcelas.length})` : `OS de nº ${o.numero}${comEtapa}`,
          pessoaId: o.clienteId, categoriaId: rec.categoriaId, formaPagamentoId: p.formaPagamentoId ?? o.formaPagamentoId, valor: p.valor,
          vencimento: p.vencimento, competencia: o.saida ?? o.entrada, parcela: p.numero, totalParcelas: parcelas.length, origemTipo: "OS", origemId: o.id, osEtapa, centroCustoId: centro, empresaId: o.empresaId,
          rateio: { create: rec.rateio },
        },
      });
      await taxaDaParcela(tx, l, p);
    }
    return;
  }
  const partes = servicosPorParcela(parcelas, div.servicos, div.total);
  const sufixo = (p: ParcelaFin) => (parcelas.length > 1 ? ` (${p.numero}/${parcelas.length})` : "");
  // peças (com frete e outros) na empresa da OS
  if (div.pecas > 0) {
    await garantirPadroes(tx);
    const centro = await centroPorNome(tx, o.centroCusto);
    const rec = await receitaDocumento(tx, parte.totalProdutos > 0 ? div.pecas : 0, parte.totalProdutos > 0 ? 0 : div.pecas);
    for (const [i, p] of parcelas.entries()) {
      const valor = Math.round((Number(p.valor) - partes[i]) * 100) / 100;
      if (!(valor > 0)) continue;
      const l = await tx.lancamento.create({
        data: {
          tipo: "RECEBER", descricao: `OS de nº ${o.numero}${comEtapa} – peças${sufixo(p)}`, pessoaId: o.clienteId, categoriaId: rec.categoriaId, formaPagamentoId: p.formaPagamentoId ?? o.formaPagamentoId,
          valor: D(valor), vencimento: p.vencimento, competencia: o.saida ?? o.entrada, parcela: p.numero, totalParcelas: parcelas.length, origemTipo: "OS", origemId: o.id, osEtapa, centroCustoId: centro, empresaId: o.empresaId,
        },
      });
      await taxaDaParcela(tx, l, p);
    }
  }
  // serviços na empresa escolhida: plano de contas, forma, centro de custo e Inter dela (a estrutura é separada por empresa)
  const formas = new Map((await tx.formaPagamento.findMany({ where: { id: { in: parcelas.map((p) => p.formaPagamentoId ?? o.formaPagamentoId).filter((x): x is string => !!x) } }, select: { id: true, nome: true } })).map((f) => [f.id, f.nome]));
  const empresaOs = o.empresaId ? await tx.empresa.findUnique({ where: { id: o.empresaId }, select: { nomeFantasia: true, razaoSocial: true } }) : null;
  await naLoja(fora, async () => {
    await garantirPadroes(tx);
    const centro = await centroPorNome(tx, o.centroCusto);
    const cat = await categoria(tx, "Prestação de serviços", "RECEBER");
    const formaNaEmpresa = new Map<string, string | null>();
    for (const [id, nome] of formas) formaNaEmpresa.set(id, (await tx.formaPagamento.findUnique({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome } }, select: { id: true } }))?.id ?? null);
    for (const [i, p] of parcelas.entries()) {
      if (!(partes[i] > 0)) continue;
      const formaOs = p.formaPagamentoId ?? o.formaPagamentoId;
      const l = await tx.lancamento.create({
        data: {
          tipo: "RECEBER", descricao: `Serviços da OS nº ${o.numero}${comEtapa}${sufixo(p)}`, pessoaId: o.clienteId, categoriaId: cat.id, formaPagamentoId: formaOs ? formaNaEmpresa.get(formaOs) ?? null : null,
          valor: D(partes[i]), vencimento: p.vencimento, competencia: o.saida ?? o.entrada, parcela: p.numero, totalParcelas: parcelas.length, origemTipo: "OS", origemId: o.id, osEtapa, centroCustoId: centro, empresaId: fora,
          observacao: `Serviços da OS nº ${o.numero}${comEtapa}${empresaOs ? ` da ${empresaOs.nomeFantasia || empresaOs.razaoSocial}` : ""} (as peças são cobradas por ela)`,
        },
      });
      await taxaDaParcela(tx, l, p);
    }
  });
}

/** Lança as parcelas da conclusão da OS (o total menos as etapas já faturadas) em contas a receber. */
async function lancarFinanceiro(tx: Tx, osId: string) {
  const o = await tx.ordemServico.findUniqueOrThrow({ where: { id: osId }, include: {
    parcelas: { orderBy: { numero: "asc" } }, produtos: { select: { subtotal: true, etapa: true } }, servicos: { select: { subtotal: true, etapa: true } }, etapas: true,
  } });
  const parte = parteConclusao(o, o.produtos, o.servicos, o.etapas);
  if (!(parte.total > 0)) return;
  const base: ParcelaFin[] = o.parcelas.length ? o.parcelas : [{ numero: 1, vencimento: o.saida ?? o.entrada, valor: parte.total, formaPagamentoId: o.formaPagamentoId, bandeira: null, vezes: null }];
  // parcelas gravadas antes de uma etapa ser faturada: reparte o que falta na mesma proporção
  const parcelas = Math.abs(base.reduce((s, p) => s + Number(p.valor), 0) - parte.total) > 0.009 ? reajustarValores(base, parte.total).map((p) => ({ ...p, valor: D(p.valor) })) : base;
  await lancarContas(tx, o, parte, parcelas, empresaDosServicos(o));
}

/** Contas da conclusão (sem etapa) já lançadas, inclusive as agrupadas num título do financeiro. */
export async function temContasConclusao(tx: Tx, osId: string) {
  return (await tx.lancamento.count({ where: { origemTipo: "OS", origemId: osId, osEtapa: null } })) + (await tx.lancamentoAgrupado.count({ where: { origemTipo: "OS", origemId: osId, osEtapa: null } })) > 0;
}

/** Passagem de uma situação para outra: estoque, financeiro e data de saída. */
export async function aplicar(tx: Tx, osId: string, de: EstadoEstoque, para: SituacaoOsConfig,
  opts: { refazerItens?: () => Promise<void>; refazerFinanceiro?: boolean; permitirNegativo?: boolean; forcar?: boolean; usuarioId?: string; usuarioNome?: string }) {
  const temLanc = await temContasConclusao(tx, osId);
  const novo = estadoDe(para.estoque);
  // item avulso (sem cadastro) conclui e fatura como na venda: não mexe no estoque; só a NF-e das peças recusa
  // as contas das etapas já faturadas ficam (a OS segue aberta até a conclusão); só o cancelamento da OS as desfaz
  if (temLanc && (!para.financeiro || opts.refazerFinanceiro)) await cancelarRecebimentos(tx, "OS", osId, opts.forcar, { osEtapa: null });
  if (enumDe(para) === "CANCELADA" && (await tx.osEtapa.count({ where: { osId } }))) {
    await cancelarRecebimentos(tx, "OS", osId, opts.forcar);
    await tx.osEtapa.deleteMany({ where: { osId } });
  }
  if (opts.refazerItens || novo !== de) de = await estadoEfetivo(tx, osId, de, opts.usuarioId);
  if (opts.refazerItens) {
    await transicionarEstoque(tx, "OS", osId, de, "LIVRE", itensDoc(tx, osId), opts);
    await opts.refazerItens();
    await transicionarEstoque(tx, "OS", osId, "LIVRE", novo, itensDoc(tx, osId), opts);
  } else {
    await transicionarEstoque(tx, "OS", osId, de, novo, itensDoc(tx, osId), opts);
  }
  const atual = await tx.ordemServico.findUniqueOrThrow({ where: { id: osId }, select: { saida: true, situacao: true, numero: true } });
  await tx.ordemServico.update({ where: { id: osId }, data: { situacaoId: para.id, situacao: enumDe(para), ...(para.preencherSaida && !atual.saida ? { saida: new Date() } : {}) } });
  // OS cancelada: o orçamento que a gerou fica livre para gerar venda ou OS de novo
  if (enumDe(para) === "CANCELADA" && atual.situacao !== "CANCELADA") await liberarOrcamentos(tx, { osId }, `OS nº ${atual.numero} cancelada`, opts.usuarioNome);
  const aindaTem = await temContasConclusao(tx, osId); // conta agrupada no financeiro também conta (não lança de novo)
  if (para.financeiro && !aindaTem) await lancarFinanceiro(tx, osId);
}

/**
 * O formulário regrava os itens da OS; para não perder o que o técnico marcou (quem lançou, instalado e as fotos),
 * cada linha nova herda as marcas da linha antiga com o mesmo id ou, sem id, do mesmo produto/serviço.
 */
async function marcasDosItens(tx: Tx, tipo: "produto" | "servico", osId: string) {
  const sel = { id: true, criadoPorId: true, instalado: true, instaladoEm: true, instaladoPorId: true } as const;
  const antigos = tipo === "produto"
    ? (await tx.osItemProduto.findMany({ where: { osId }, select: { ...sel, produtoId: true }, orderBy: [{ ordem: "asc" }, { createdAt: "asc" }] })).map(({ produtoId, ...r }) => ({ ...r, itemId: produtoId }))
    : (await tx.osItemServico.findMany({ where: { osId }, select: { ...sel, servicoId: true }, orderBy: [{ ordem: "asc" }, { createdAt: "asc" }] })).map(({ servicoId, ...r }) => ({ ...r, itemId: servicoId }));
  const usados = new Set<string>();
  return (linhaId: string | undefined, itemId: string) => {
    const a = antigos.find((x) => !usados.has(x.id) && x.id === linhaId) ?? antigos.find((x) => !usados.has(x.id) && x.itemId === itemId);
    if (!a) return null;
    usados.add(a.id);
    return { id: a.id, marcas: { criadoPorId: a.criadoPorId, instalado: a.instalado, instaladoEm: a.instaladoEm, instaladoPorId: a.instaladoPorId } };
  };
}

const moverFotos = (tx: Tx, osId: string, de: string, para: string) =>
  de === para ? null : tx.anexo.updateMany({ where: { entidade: "OS_FOTO", entidadeId: osId, referencia: de }, data: { referencia: para } });

export async function proximoNumeroOs() {
  const [s, m] = await Promise.all([prisma.sequencia.findUnique({ where: { chave: await chaveDoc("OS") } }), prisma.ordemServico.aggregate({ _max: { numero: true } })]);
  return Math.max(s?.valor ?? 0, m._max.numero ?? 0) + 1;
}

/**
 * Confere a empresa escolhida para faturar os serviços: precisa estar cadastrada e ativa. Devolve null quando é a
 * própria empresa da OS (OS antiga sem empresa = a principal), para não dividir à toa.
 */
async function empresaServicosValida(tx: Tx, empresaOs: string | null, escolhida: string | null) {
  if (!escolhida) return null;
  const e = await tx.empresa.findUnique({ where: { id: escolhida }, select: { id: true, ativa: true, razaoSocial: true } });
  if (!e) throw new OsError("A empresa escolhida para faturar os serviços não existe mais");
  const principal = (await tx.empresa.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } }))?.id ?? null;
  if (e.id === (empresaOs ?? principal)) return null;
  if (!e.ativa) throw new OsError(`A empresa ${e.razaoSocial} está inativa: escolha outra para faturar os serviços`);
  return e.id;
}

/** Cadastra ou altera a OS inteira (todos os blocos do formulário), numa transação. */
export async function salvarOrdem(d: DadosOs, u: Usuario, id?: string, opts: { permitirNegativo?: boolean; forcar?: boolean } = {}) {
  if (!t(d.clienteId)) throw new OsError("Informe o cliente");
  const entradaEm = dataLocalSP(d.entrada);
  if (!entradaEm) throw new OsError("Informe a data de entrada");
  const saidaEm = dataLocalSP(d.saida);
  if (saidaEm && saidaEm < entradaEm) throw new OsError("A saída não pode ser antes da entrada");
  if (!t(d.canal)) throw new OsError("Informe o canal de venda");
  // vazio = o formulário não escolheu; sem o campo (cópia, junção, chamadas antigas) = manutenção
  if (d.tipoAtendimento === "") throw new OsError("Informe se é visita técnica no local ou equipamento para manutenção");
  const visita = d.tipoAtendimento === "VISITA";
  const descricaoVisita = visita ? t(d.descricaoVisita ?? "") : null;
  if (visita && !descricaoVisita) throw new OsError("Informe a descrição da visita técnica");
  // visita no local não tem equipamento; manutenção segue como sempre
  const equipamentos = visita ? [] : d.equipamentos.filter((e) => Object.values(e).some((v) => v.trim()));
  for (const [i, e] of equipamentos.entries()) if (!e.equipamento.trim()) throw new OsError(`Informe o nome do equipamento ${i + 1}`);
  const semTroca = d.produtos.find((l) => !l.avulso && !l.produtoId && l.eraAvulso);
  if (semTroca) throw new OsError(`Escolha o produto cadastrado no lugar do item avulso "${semTroca.eraAvulso}"`);
  const { linhas: produtos, erro: erroAvulso } = linhasProdutos(d.produtos.map((l) => ({ ...l })));
  if (erroAvulso) throw new OsError(erroAvulso);
  const servicos = d.servicos.filter((l) => l.servicoId);
  for (const l of [...produtos, ...servicos]) if (!(n(l.quantidade) > 0)) throw new OsError(`Informe a quantidade de ${l.nome || "todos os itens"}`);
  // item avulso aponta para o produto de sistema (sem estoque/reserva) e guarda a descrição digitada
  if (produtos.some((l) => l.avulso)) {
    const avulsoId = await produtoAvulsoId(prisma);
    for (const l of produtos) if (l.avulso) { l.produtoId = avulsoId; l.localOrigemId = ""; }
  }
  const descr = (l: { avulso?: boolean; nome: string }) => (l.avulso ? l.nome.trim() : null);
  const tot = totaisOs({ ...d, produtos, servicos });
  if (tot.total < 0) throw new OsError("O desconto é maior que o valor da OS");
  // faturamento por etapas: o pagamento do formulário é só do que falta (a conclusão); as etapas já têm as contas delas
  const etapaDe = (l: { etapa?: string }) => { const e = Math.trunc(n(l.etapa ?? "")); return e > 0 ? e : null; };
  const faturadas = id ? await prisma.osEtapa.findMany({ where: { osId: id }, orderBy: { numero: "asc" } }) : [];
  const faturado = Math.round(faturadas.reduce((s, e) => s + Number(e.total), 0) * 100) / 100;
  const aFaturar = Math.round((tot.total - faturado) * 100) / 100;
  if (aFaturar < -0.009) throw new OsError(`O total da OS (${tot.total.toFixed(2)}) ficou menor que o já faturado nas etapas (${faturado.toFixed(2)})`);

  let parcelas: { numero: number; vencimento: Date; valor: Prisma.Decimal; formaPagamentoId: string | null; observacao: string | null; bandeira: string | null; vezes: number | null }[];
  if (faturadas.length && !(aFaturar > 0)) {
    parcelas = []; // tudo já faturado nas etapas
  } else if (d.condicao === "PARCELADO") {
    if (!d.parcelas.length) throw new OsError("Clique em Gerar parcelas");
    const soma = d.parcelas.reduce((s, p) => s + n(p.valor), 0);
    if (Math.abs(soma - aFaturar) > 0.009) throw new OsError(faturadas.length
      ? `A soma das parcelas (${soma.toFixed(2)}) não fecha com o que falta faturar na conclusão (${aFaturar.toFixed(2)}; as etapas já faturaram ${faturado.toFixed(2)}). Gere as parcelas de novo.`
      : `A soma das parcelas (${soma.toFixed(2)}) não fecha com o total (${tot.total.toFixed(2)}). Gere as parcelas de novo.`);
    parcelas = d.parcelas.map((p, i) => {
      if (!t(p.vencimento)) throw new OsError(`Informe o vencimento da parcela ${i + 1}`);
      return { numero: i + 1, vencimento: parseDia(p.vencimento), valor: D(n(p.valor)), formaPagamentoId: t(p.formaPagamentoId) ?? t(d.formaPagamentoId), observacao: t(p.observacao), ...cartao(p.bandeira, p.vezes) };
    });
  } else {
    const venc = dia(d.vencimento) ?? (saidaEm ? parseDia(saidaEm.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" })) : parseDia(d.entrada.slice(0, 10)));
    parcelas = [{ numero: 1, vencimento: venc, valor: D(aFaturar), formaPagamentoId: t(d.formaPagamentoId), observacao: null, ...cartao(d.bandeira, d.vezes) }];
  }
  const prioridades = ["BAIXA", "MEDIA", "ALTA", "URGENTE", "MUITO_URGENTE"];
  const agendaInicio = dataLocalSP(d.agendaInicio ?? "");
  if (t(d.agendaInicio) && !agendaInicio) throw new OsError("Data do agendamento inválida");
  const tecnicoIds = [...new Set(d.tecnicoIds.filter(Boolean))];
  const empresaServicosEscolhida = servicos.length ? t(d.empresaServicosId) : null;

  const dados = {
    clienteId: d.clienteId, vendedorId: t(d.vendedorId), tecnicoId: tecnicoIds[0] ?? null, tecnicoIds, equipeId: t(d.equipeId),
    agendaInicio, agendaDuracaoMin: agendaInicio ? Math.trunc(n(d.agendaDuracao ?? "")) || null : null,
    entrada: entradaEm, saida: saidaEm, previsao: saidaEm, prioridade: prioridades.includes(d.prioridade) ? (d.prioridade as PrioridadeOs) : null,
    canal: d.canal, tipoAtendimento: visita ? "VISITA" : "MANUTENCAO", descricaoVisita, centroCusto: t(d.centroCusto), transportadoraId: t(d.transportadoraId), frete: D(tot.frete), outros: D(tot.outros),
    mostrarEntrega: d.mostrarEntrega, enderecoEntregaId: d.mostrarEntrega ? t(d.enderecoEntregaId) : null,
    totalProdutos: D(tot.produtos), totalServicos: D(tot.servicos), desconto: D(tot.desconto), descontoPercentual: d.descontoPct ? new Prisma.Decimal(n(d.desconto)) : null,
    total: D(tot.total), exibirTotal: d.exibirTotal, condicao: d.condicao, formaPagamentoId: t(d.formaPagamentoId), intervaloDias: Math.trunc(n(d.intervaloDias)) || 30,
    observacoes: t(d.observacoes), observacaoInterna: t(d.observacaoInterna), camposExtras: (d.camposExtras ?? {}) as Prisma.InputJsonValue,
    empresaServicosId: null as string | null, obra: t(d.obra ?? ""),
  };
  // o local de origem (item no carro da equipe) também muda a reserva
  const chave = (produtoId: string, descricao: string | null) => `${produtoId}~${descricao ?? ""}`;
  const assinaturaItens = (l: { produtoId: string; descricao: string | null; quantidade: number; localOrigemId: string | null }[]) => l.map((x) => `${chave(x.produtoId, x.descricao)}:${x.quantidade}:${x.localOrigemId ?? ""}`).sort().join("|");
  const novosItens = produtos.map((l) => ({ produtoId: l.produtoId, descricao: descr(l), quantidade: n(l.quantidade), localOrigemId: t(l.localOrigemId) }));
  const assinaturaFin = (empServ: string | null, servicosLiq: number, total: number, ps: { vencimento: Date; valor: Prisma.Decimal; formaPagamentoId: string | null; bandeira?: string | null; vezes?: number | null }[]) =>
    `${empServ ? `${empServ}:${servicosLiq.toFixed(2)}` : ""}#${total.toFixed(2)}#${ps.map((p) => `${p.vencimento.toISOString().slice(0, 10)}:${Number(p.valor).toFixed(2)}:${p.formaPagamentoId ?? ""}:${p.bandeira ?? ""}:${p.vezes ?? ""}`).join("|")}`;

  const salva = await prisma.$transaction(async (tx) => {
    const custos = new Map((await tx.produto.findMany({ where: { id: { in: produtos.map((p) => p.produtoId) } }, select: { id: true, custo: true } })).map((p) => [p.id, p.custo]));
    const criarItens = async (osId: string) => {
      const casar = await marcasDosItens(tx, "produto", osId);
      await tx.osItemProduto.deleteMany({ where: { osId } });
      for (const [i, l] of produtos.entries()) {
        const antigo = casar(l.id, l.produtoId);
        const novo = await tx.osItemProduto.create({ data: { osId, ordem: i, etapa: etapaDe(l), produtoId: l.produtoId, descricao: descr(l), detalhes: t(l.detalhes), quantidade: new Prisma.Decimal(n(l.quantidade)), tipoValorId: t(l.tipoValorId), valorUnit: D(n(l.valorUnit)), custoUnit: custos.get(l.produtoId) ?? 0, desconto: D(descontoLinha(n(l.quantidade) * n(l.valorUnit), l.desconto, l.descontoPct)), subtotal: D(subtotalProduto(l)), ...antigo?.marcas, localOrigemId: t(l.localOrigemId) } });
        if (antigo) await moverFotos(tx, osId, antigo.id, novo.id);
      }
    };
    const criarServicos = async (osId: string) => {
      const casar = await marcasDosItens(tx, "servico", osId);
      await tx.osItemServico.deleteMany({ where: { osId } });
      for (const [i, l] of servicos.entries()) {
        const antigo = casar(l.id, l.servicoId);
        const novo = await tx.osItemServico.create({ data: { osId, ordem: i, etapa: etapaDe(l), servicoId: l.servicoId, detalhes: t(l.detalhes), quantidade: new Prisma.Decimal(n(l.quantidade)), valorUnit: D(n(l.valorUnit)), desconto: D(descontoLinha(n(l.quantidade) * n(l.valorUnit), l.desconto, l.descontoPct)), subtotal: D(subtotalServico(l)), ...antigo?.marcas } });
        if (antigo) await moverFotos(tx, osId, antigo.id, novo.id);
      }
    };
    const criarEquipamentos = async (osId: string) => {
      await tx.osEquipamento.deleteMany({ where: { osId } });
      await tx.osEquipamento.createMany({ data: equipamentos.map((e, i) => ({ osId, ordem: i + 1, equipamento: e.equipamento.trim(), marca: t(e.marca), modelo: t(e.modelo), serie: t(e.serie), condicoes: t(e.condicoes), defeitos: t(e.defeitos), acessorios: t(e.acessorios), solucao: t(e.solucao), laudo: t(e.laudo), garantia: t(e.garantia) })) });
    };
    const para = t(d.situacaoId) ? await tx.situacaoOsConfig.findUniqueOrThrow({ where: { id: d.situacaoId } }) : await situacaoPadraoOs(tx);
    const numeroInformado = Math.trunc(n(d.numero));

    if (id) {
      const atual = await travar(tx, id);
      if (atual.situacaoCfg && !atual.situacaoCfg.permiteEdicao) throw new OsError(`OS na situação "${atual.situacaoCfg.nome}" não podem ser editadas`);
      if (u.papel && atual.situacaoCfg?.bloqueados.includes(u.papel) && atual.situacaoId !== para.id) throw new OsError(`Seu grupo não pode trocar a situação "${atual.situacaoCfg.nome}"`);
      const numero = numeroInformado > 0 ? numeroInformado : atual.numero;
      if (numero !== atual.numero && (await numeroEmUso(tx.ordemServico, numero, atual.empresaId))) throw new OsError(`Já existe a OS nº ${numero}`);
      const existentes = await tx.osItemProduto.findMany({ where: { osId: id } });
      const antigas = await tx.osParcela.findMany({ where: { osId: id }, orderBy: { numero: "asc" } });
      const mudouItens = assinaturaItens(existentes.map((e) => ({ produtoId: e.produtoId, descricao: e.descricao, quantidade: Number(e.quantidade), localOrigemId: e.localOrigemId }))) !== assinaturaItens(novosItens);
      dados.empresaServicosId = await empresaServicosValida(tx, atual.empresaId, empresaServicosEscolhida);
      if ((dados.empresaServicosId ?? null) !== (atual.empresaServicosId ?? null)
        && (await tx.notaFiscal.count({ where: { origemTipo: "OS", origemId: id, modelo: "NFSE", status: { in: ["AUTORIZADA", "ENVIADA"] } } })))
        throw new OsError("A NFS-e dos serviços desta OS já foi emitida: cancele a NFS-e antes de trocar a empresa que fatura os serviços");
      const servicosAntes = await tx.osItemServico.findMany({ where: { osId: id } });
      // itens de etapa já faturada não mudam (as contas e a nota da etapa saíram com eles)
      if (faturadas.length) {
        const nums = new Set(faturadas.map((e) => e.numero));
        const ass = (l: { tipo: string; item: string; etapa: number | null; quantidade: number; subtotal: number }[]) =>
          l.filter((x) => x.etapa != null && nums.has(x.etapa)).map((x) => `${x.etapa}:${x.tipo}:${x.item}:${x.quantidade}:${x.subtotal.toFixed(2)}`).sort().join("|");
        const antes = ass([...existentes.map((e) => ({ tipo: "P", item: chave(e.produtoId, e.descricao), etapa: e.etapa, quantidade: Number(e.quantidade), subtotal: Number(e.subtotal) })),
          ...servicosAntes.map((e) => ({ tipo: "S", item: e.servicoId, etapa: e.etapa, quantidade: Number(e.quantidade), subtotal: Number(e.subtotal) }))]);
        const depois = ass([...produtos.map((l) => ({ tipo: "P", item: chave(l.produtoId, descr(l)), etapa: etapaDe(l), quantidade: n(l.quantidade), subtotal: subtotalProduto(l) })),
          ...servicos.map((l) => ({ tipo: "S", item: l.servicoId, etapa: etapaDe(l), quantidade: n(l.quantidade), subtotal: subtotalServico(l) }))]);
        if (antes !== depois) throw new OsError(`Os itens da${faturadas.length > 1 ? "s" : ""} etapa${faturadas.length > 1 ? "s" : ""} ${faturadas.map((e) => e.numero).join(", ")} já foram faturados: para mudar esses itens, desfaça o faturamento da etapa (aba Etapas da OS)`);
      }
      const mudouFin = assinaturaFin(atual.empresaServicosId, valorServicos(atual), Number(atual.total) - faturado, antigas)
        !== assinaturaFin(dados.empresaServicosId, valorServicos({ totalProdutos: tot.produtos, totalServicos: tot.servicos, desconto: tot.desconto }), aFaturar, parcelas);
      const equipAntes = await tx.osEquipamento.findMany({ where: { osId: id }, orderBy: { ordem: "asc" } });
      const nomesItens = new Map([
        ...(await tx.produto.findMany({ where: { id: { in: [...existentes.map((e) => e.produtoId), ...produtos.map((p) => p.produtoId)] } }, select: { id: true, nome: true } })).map((p) => [`P${p.id}`, p.nome] as const),
        ...(await tx.servico.findMany({ where: { id: { in: [...servicosAntes.map((e) => e.servicoId), ...servicos.map((p) => p.servicoId)] } }, select: { id: true, nome: true } })).map((p) => [`S${p.id}`, p.nome] as const),
      ]);
      const pessoasIds = [...atual.tecnicoIds, atual.tecnicoId, ...tecnicoIds].filter((x): x is string => !!x);
      const nomesUsu = new Map((await tx.usuario.findMany({ where: { id: { in: pessoasIds } }, select: { id: true, nome: true } })).map((x) => [x.id, x.nome]));
      const equipeIds = [atual.equipeId, t(d.equipeId)].filter((x): x is string => !!x);
      const nomesEquipe = new Map((await tx.equipe.findMany({ where: { id: { in: equipeIds } }, select: { id: true, nome: true } })).map((x) => [x.id, x.nome]));
      const nomeEquip = (e: { equipamento: string; marca: string | null; modelo: string | null }) => [e.equipamento, e.marca, e.modelo].filter(Boolean).join(" ");
      const mudancas = resumoAlteracoes(
        {
          itens: [...existentes.map((e) => ({ chave: `P${chave(e.produtoId, e.descricao)}`, nome: e.descricao ?? nomesItens.get(`P${e.produtoId}`) ?? "produto", quantidade: Number(e.quantidade), valorUnit: Number(e.valorUnit) })),
            ...servicosAntes.map((e) => ({ chave: `S${e.servicoId}`, nome: nomesItens.get(`S${e.servicoId}`) ?? "serviço", quantidade: Number(e.quantidade), valorUnit: Number(e.valorUnit) }))],
          total: Number(atual.total), tecnicos: (atual.tecnicoIds.length ? atual.tecnicoIds : [atual.tecnicoId]).filter((x): x is string => !!x).map((x) => nomesUsu.get(x) ?? "?"),
          equipe: atual.equipeId ? nomesEquipe.get(atual.equipeId) ?? null : null, saida: atual.saida, observacoes: atual.observacoes, equipamentos: equipAntes.map(nomeEquip),
          tipo: rotuloTipoAtendimento(atual.tipoAtendimento), descricaoVisita: atual.descricaoVisita,
        },
        {
          itens: [...produtos.map((l) => ({ chave: `P${chave(l.produtoId, descr(l))}`, nome: descr(l) ?? nomesItens.get(`P${l.produtoId}`) ?? "produto", quantidade: n(l.quantidade), valorUnit: n(l.valorUnit) })),
            ...servicos.map((l) => ({ chave: `S${l.servicoId}`, nome: nomesItens.get(`S${l.servicoId}`) ?? "serviço", quantidade: n(l.quantidade), valorUnit: n(l.valorUnit) }))],
          total: tot.total, tecnicos: tecnicoIds.map((x) => nomesUsu.get(x) ?? "?"), equipe: dados.equipeId ? nomesEquipe.get(dados.equipeId) ?? null : null,
          saida: saidaEm, observacoes: dados.observacoes, equipamentos: equipamentos.map((e) => nomeEquip({ equipamento: e.equipamento.trim(), marca: t(e.marca), modelo: t(e.modelo) })),
          tipo: rotuloTipoAtendimento(dados.tipoAtendimento), descricaoVisita: dados.descricaoVisita,
        },
      );
      await tx.ordemServico.update({ where: { id }, data: { ...dados, numero } });
      await tx.osParcela.deleteMany({ where: { osId: id } });
      await tx.osParcela.createMany({ data: parcelas.map((p) => ({ ...p, osId: id })) });
      await criarServicos(id);
      await criarEquipamentos(id);
      if (mudouItens) await aplicar(tx, id, estadoAtual(atual), para, { ...opts, usuarioId: u.id, usuarioNome: u.nome, refazerFinanceiro: mudouFin, refazerItens: () => criarItens(id) });
      else {
        // mesmos produtos e quantidades: troca valores sem mexer nas reservas/baixas
        const porProduto = new Map(existentes.map((e) => [chave(e.produtoId, e.descricao), e]));
        for (const [i, l] of produtos.entries()) {
          const e = porProduto.get(chave(l.produtoId, descr(l)));
          if (e) await tx.osItemProduto.update({ where: { id: e.id }, data: { ordem: i, etapa: etapaDe(l), detalhes: t(l.detalhes), tipoValorId: t(l.tipoValorId), valorUnit: D(n(l.valorUnit)), desconto: D(descontoLinha(n(l.quantidade) * n(l.valorUnit), l.desconto, l.descontoPct)), subtotal: D(subtotalProduto(l)) } });
        }
        await aplicar(tx, id, estadoAtual(atual), para, { ...opts, usuarioId: u.id, usuarioNome: u.nome, refazerFinanceiro: mudouFin });
      }
      if (atual.clienteId !== d.clienteId) {
        const ficaram = await trocarClienteDasContas(tx, "OS", id, d.clienteId);
        mudancas.push(ficaram ? `cliente trocado; ${ficaram} conta(s) com boleto já registrado ficaram no cliente anterior` : "cliente trocado também nas contas a receber");
      }
      await tx.osHistorico.create({ data: { osId: id, descricao: (atual.situacaoId !== para.id ? `OS alterada e levada para "${para.nome}"` : "OS alterada") + (mudancas.length ? `: ${mudancas.join("; ")}` : ""), situacao: para.nome, usuarioNome: u.nome, usuarioId: u.id } });
      return tx.ordemServico.findUniqueOrThrow({ where: { id } });
    }

    let numero = numeroInformado;
    if (numero > 0) {
      if (await numeroEmUso(tx.ordemServico, numero)) throw new OsError(`Já existe a OS nº ${numero}`);
      await subirSequencia(tx, await chaveDoc("OS"), numero);
    } else {
      numero = await proximoDocLivre(tx, tx.ordemServico, "OS");
    }
    dados.empresaServicosId = await empresaServicosValida(tx, await lojaAtualId(), empresaServicosEscolhida);
    const o = await tx.ordemServico.create({ data: { ...dados, numero, situacao: "CANCELADA", situacaoId: para.id, criadoPorId: u.id, parcelas: { create: parcelas } } });
    await criarItens(o.id);
    await criarServicos(o.id);
    await criarEquipamentos(o.id);
    await aplicar(tx, o.id, "LIVRE", para, { ...opts, usuarioId: u.id, usuarioNome: u.nome });
    await tx.osHistorico.create({ data: { osId: o.id, descricao: "A ordem de serviço foi cadastrada no sistema", situacao: para.nome, usuarioNome: u.nome, usuarioId: u.id } });
    return tx.ordemServico.findUniqueOrThrow({ where: { id: o.id } });
  }, { timeout: 30000 });
  await aposMudarOs(salva.id);
  return salva;
}

/** Troca a situação (estoque, financeiro e data de saída seguem a nova situação). */
export async function alterarSituacaoOrdem(id: string, situacaoId: string, u: Usuario, opts: { observacao?: string; forcar?: boolean; permitirNegativo?: boolean } = {}) {
  const r = await prisma.$transaction(async (tx) => {
    const o = await travar(tx, id);
    if (u.papel && o.situacaoCfg?.bloqueados.includes(u.papel)) throw new OsError(`Seu grupo não pode trocar a situação "${o.situacaoCfg.nome}"`);
    const para = await tx.situacaoOsConfig.findUniqueOrThrow({ where: { id: situacaoId } });
    if (o.situacaoId === para.id) return { para };
    await aplicar(tx, id, estadoAtual(o), para, { ...opts, usuarioId: u.id, usuarioNome: u.nome });
    await tx.osHistorico.create({ data: { osId: id, descricao: opts.observacao?.trim() || `Situação alterada para "${para.nome}"`, situacao: para.nome, usuarioNome: u.nome, usuarioId: u.id } });
    return { para };
  }, { timeout: 30000 });
  await aposMudarOs(id);
  return r;
}

/** Excluir: devolve o estoque, apaga as contas a receber em aberto e a OS. */
export async function excluirOrdem(id: string, opts: { forcar?: boolean } = {}) {
  const evento = await prisma.ordemServico.findUnique({ where: { id }, select: { googleEventoId: true, googleAgendaId: true } });
  const numero = await prisma.$transaction(async (tx) => {
    const o = await travar(tx, id);
    const notas = await tx.notaFiscal.count({ where: { origemTipo: "OS", origemId: id, status: { in: ["AUTORIZADA", "ENVIADA"] } } });
    if (notas) throw new OsError("A OS tem nota fiscal autorizada: cancele a nota antes");
    await cancelarRecebimentos(tx, "OS", id, opts.forcar);
    await transicionarEstoque(tx, "OS", id, await estadoEfetivo(tx, id, estadoAtual(o)), "LIVRE", itensDoc(tx, id));
    await tx.anexo.deleteMany({ where: { entidade: { in: ["OS", "OS_FOTO"] }, entidadeId: id } });
    await tx.anotacao.deleteMany({ where: { entidade: "OS", entidadeId: id } });
    await liberarOrcamentos(tx, { osId: id }, `OS nº ${o.numero} excluída`);
    await tx.ordemServico.delete({ where: { id } });
    return o.numero;
  }, { timeout: 30000 });
  if (evento) await aposExcluirOs(evento);
  return numero;
}

/** "Gerar cópia": nova OS com os mesmos equipamentos e itens, na situação padrão. */
export async function clonarOrdem(id: string, u: Usuario) {
  const o = await prisma.ordemServico.findUniqueOrThrow({ where: { id }, include: { produtos: { include: { produto: true }, orderBy: { ordem: "asc" } }, servicos: { include: { servico: true }, orderBy: { ordem: "asc" } }, equipamentos: { orderBy: { ordem: "asc" } } } });
  const agora = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 16);
  const f = (x: Prisma.Decimal | number) => Number(x).toFixed(2).replace(".", ",");
  return salvarOrdem({
    tipo: "SERVICO", numero: "", clienteId: o.clienteId, clienteNome: "", data: agora.slice(0, 10), validade: "", vendedorId: o.vendedorId ?? "",
    prazoEntrega: "", aosCuidados: "", canal: o.canal, centroCusto: o.centroCusto ?? "", introducao: "", situacaoId: "",
    produtos: o.produtos.map((i) => ({ produtoId: i.produtoId, avulso: !!i.descricao, nome: i.descricao ?? i.produto.nome, codigo: i.produto.codigo, unidade: i.produto.unidade, detalhes: i.detalhes ?? "", quantidade: String(Number(i.quantidade)), tipoValorId: i.tipoValorId ?? "", valorUnit: f(i.valorUnit), desconto: f(i.desconto), descontoPct: false })),
    servicos: o.servicos.map((i) => ({ servicoId: i.servicoId, nome: i.servico.nome, codigo: i.servico.codigo, detalhes: i.detalhes ?? "", quantidade: String(Number(i.quantidade)), valorUnit: f(i.valorUnit), desconto: f(i.desconto), descontoPct: false })),
    transportadoraId: o.transportadoraId ?? "", transportadoraNome: "", frete: f(o.frete), mostrarEntrega: o.mostrarEntrega, enderecoEntregaId: o.enderecoEntregaId ?? "",
    desconto: f(o.desconto), descontoPct: false, exibirTotal: o.exibirTotal, gerarCondicoes: true, condicao: "AVISTA", formaPagamentoId: o.formaPagamentoId ?? "", vencimento: "",
    intervaloDias: String(o.intervaloDias), numParcelas: "1", primeiraParcela: "", parcelas: [], observacoes: o.observacoes ?? "", observacaoInterna: o.observacaoInterna ?? "",
    camposExtras: (o.camposExtras ?? {}) as Record<string, string>,
    tipoAtendimento: o.tipoAtendimento, descricaoVisita: o.descricaoVisita ?? "",
    entrada: agora, saida: "", prioridade: o.prioridade ?? "", tecnicoIds: o.tecnicoIds, equipeId: o.equipeId ?? "", outros: f(o.outros), empresaServicosId: o.empresaServicosId ?? "",
    equipamentos: o.equipamentos.map((e) => ({ equipamento: e.equipamento, marca: e.marca ?? "", modelo: e.modelo ?? "", serie: e.serie ?? "", condicoes: e.condicoes ?? "", defeitos: e.defeitos ?? "", acessorios: e.acessorios ?? "", solucao: "", laudo: "", garantia: e.garantia ?? "" })),
  }, u);
}

// ---------- lista

export type ParamsOs = Record<string, string | undefined>;

/** Filtros da lista e do kanban: período (pela entrada), busca simples e busca avançada do Gestão Click. */
/** `pessoas`: clientes já achados para as palavras de sp.q (pessoasDaBusca), para a busca não abrir o cliente de cada OS. */
export function whereOrdens(sp: ParamsOs, pessoas?: PessoasDaBusca): Prisma.OrdemServicoWhereInput {
  const w: Prisma.OrdemServicoWhereInput[] = [];
  const buscando = !!(sp.s === "abertas" || sp.q || sp.codigo || sp.de || sp.ate || sp.sde || sp.sate || sp.cli || sp.eq || sp.marca || sp.modelo || sp.serie || sp.visita || sp.obra);
  const per = buscando && !sp.periodo ? null : periodoDia(sp.periodo, sp.pde, sp.pate);
  const H = 3 * 3600_000;
  if (per) w.push({ entrada: { gte: new Date(per.de.getTime() + H), lt: new Date(per.ate.getTime() + 86400_000 + H) } });
  const ini = (s: string) => new Date(`${s}T00:00:00-03:00`), fim = (s: string) => new Date(`${s}T23:59:59.999-03:00`);
  // cada palavra em qualquer ordem: nº da OS, cliente, equipamento (nome, marca, modelo, série) e descrição da visita
  w.push(...cadaPalavra(sp.q, (p): Prisma.OrdemServicoWhereInput[] => {
    const num = numeroPalavra(p);
    return [...(num ? [{ numero: num }] : []), ...daPessoa<Prisma.OrdemServicoWhereInput>(pessoas, p, "clienteId", "cliente"),
      { equipamentos: { some: { OR: [{ equipamento: contem(p) }, { marca: contem(p) }, { modelo: contem(p) }, { serie: contem(p) }] } } },
      { descricaoVisita: contem(p) }];
  }));
  if (sp.codigo) w.push({ numero: Number(sp.codigo) || -1 });
  if (sp.de || sp.ate) w.push({ entrada: { ...(sp.de ? { gte: ini(sp.de) } : {}), ...(sp.ate ? { lte: fim(sp.ate) } : {}) } });
  if (sp.sde || sp.sate) w.push({ saida: { ...(sp.sde ? { gte: ini(sp.sde) } : {}), ...(sp.sate ? { lte: fim(sp.sate) } : {}) } });
  if (sp.cli) w.push({ clienteId: sp.cli });
  if (sp.pri) w.push({ prioridade: sp.pri as PrioridadeOs });
  for (const [k, campo] of [["eq", "equipamento"], ["marca", "marca"], ["modelo", "modelo"], ["serie", "serie"]] as const)
    if (sp[k]) w.push({ equipamentos: { some: { [campo]: { contains: sp[k], mode: "insensitive" } } } });
  if (sp.tipo === "VISITA" || sp.tipo === "MANUTENCAO") w.push({ tipoAtendimento: sp.tipo });
  if (sp.visita) w.push(...cadaPalavra(sp.visita, (p): Prisma.OrdemServicoWhereInput[] => [{ descricaoVisita: contem(p) }]));
  if (sp.prod) w.push({ produtos: { some: { produtoId: sp.prod } } });
  if (sp.serv) w.push({ servicos: { some: { servicoId: sp.serv } } });
  if (sp.vend) w.push({ vendedorId: sp.vend });
  if (sp.tec) w.push({ tecnicoIds: { has: sp.tec } });
  if (sp.cc) w.push({ centroCusto: sp.cc });
  // obra: as OS da mesma obra, de qualquer mês (link "Obra" da OS)
  if (sp.obra) w.push({ obra: sp.obra });
  if (sp.s === "abertas") w.push({ situacao: { in: ["ABERTA", "EM_ANDAMENTO", "AGUARDANDO_PECA", "AGUARDANDO_APROVACAO"] } });
  else if (sp.s) w.push({ situacaoId: sp.s });
  else w.push({ OR: [{ situacaoId: null }, { situacaoCfg: { exibir: true } }] });
  return { AND: w };
}

export function ordemOrdens(o?: string): Prisma.OrdemServicoOrderByWithRelationInput[] {
  const dir = o?.startsWith("-") ? "desc" : o ? "asc" : "desc";
  const c = o?.replace(/^-/, "");
  // Desempate fixo: nº maior primeiro e, com o mesmo nº em empresas diferentes, o id. Sem ele o banco devolve as
  // empatadas em qualquer ordem: uma OS podia repetir ou faltar ao trocar de página da lista, e os cartões mudavam
  // de lugar ao abrir a coluna inteira do quadro.
  const id: Prisma.OrdemServicoOrderByWithRelationInput = { id: "asc" };
  const empate = [{ numero: "desc" as const }, id];
  if (c === "cliente") return [{ cliente: { nome: dir } }, ...empate];
  if (c === "entrada") return [{ entrada: dir }, ...empate];
  if (c === "saida") return [{ saida: dir }, ...empate];
  if (c === "valor") return [{ total: dir }, ...empate];
  if (c === "tecnico") return [{ tecnico: { nome: dir } }, ...empate];
  if (c === "situacao") return [{ situacaoCfg: { nome: dir } }, ...empate];
  if (c === "numero") return [{ numero: dir }, id];
  // padrão: as mais novas primeiro, pela data de entrada (o número pode vir fora de ordem da migração da outra empresa)
  return [{ entrada: dir }, { numero: dir }, id];
}
