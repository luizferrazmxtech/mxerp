import { centroPorNome } from "@/lib/financeiro/plano";
import { canalPorSlug } from "@/lib/marketplaces/motor/canais";
import { Prisma, type EstoqueSituacao, type PapelUsuario, type SituacaoVenda, type SituacaoVendaConfig } from "@prisma/client";
import { prisma, type Tx } from "@/lib/db";
import { entrada } from "@/lib/estoque/estoque";
import { localDaLoja, localEhCarro } from "@/lib/estoque/entrada";
import { transicionarEstoque, type EstadoEstoque } from "@/lib/estoque/transicao";
import { cancelarRecebimentos, temContas } from "@/lib/financeiro/lancamentos";
import { taxaDaParcela } from "@/lib/financeiro/taxas";
import { liberarNegociacaoDaVenda } from "@/lib/veiculos/troca";
import { cartao } from "@/lib/financeiro/taxasCartao";
import { categoria, garantirPadroes, receitaDocumento } from "@/lib/financeiro/padroes";
import { chaveDoc, numeroEmUso, proximoDoc, proximoDocLivre, subirSequencia } from "@/lib/sequencia";
import { diaSP, parseDia, periodoDia } from "@/lib/datas";
import { descontoLinha, linhasProdutos, lerNumero, subtotalProduto, subtotalServico, totais, type DadosOrcamento } from "@/lib/orcamentos/tipos";
import { produtoAvulsoId } from "@/lib/itens/avulso";
import { cadaPalavra, contem, numeroPalavra } from "@/lib/busca/palavras";
import { daPessoa, pessoasDaBusca } from "@/lib/busca/pessoas";
import { liberarOrcamentos, previaOrcamentos } from "@/lib/orcamentos/vinculos";
import { ATIVOS as BOLETOS_ATIVOS } from "@/lib/financeiro/boletos";
import { tituloAgrupado } from "@/lib/financeiro/agrupar";
import { trocarClienteDasContas } from "@/lib/financeiro/clienteDasContas";

/**
 * Pedido de venda completo (padrão Gestão Click). A situação configurável decide o que acontece:
 * estoque (reservar, lançar ou não mexer) e financeiro (lançar as parcelas em contas a receber).
 */

export type DadosPedido = DadosOrcamento;
type Usuario = { id: string; nome: string; papel?: PapelUsuario };

export class PedidoError extends Error {}

const t = (s: string | undefined | null) => (s ?? "").trim() || null;
const n = (s: string) => lerNumero(s) ?? 0;
const D = (v: number) => new Prisma.Decimal(v.toFixed(2));
const dia = (s: string) => (t(s) ? parseDia(s) : null);

export const estadoDe = (e: EstoqueSituacao): EstadoEstoque => (e === "LANCAR" ? "BAIXADO" : e === "RESERVAR" ? "RESERVADO" : "LIVRE");
/** A coluna antiga `situacao` continua sendo o "estado" usado pelo PDV, caixa, notas e relatórios. */
export const enumDe = (e: EstoqueSituacao): SituacaoVenda => (e === "LANCAR" ? "CONCLUIDA" : e === "RESERVAR" ? "ABERTA" : "CANCELADA");
export const estadoDoEnum = (s: SituacaoVenda): EstadoEstoque => (s === "CONCLUIDA" ? "BAIXADO" : s === "ABERTA" ? "RESERVADO" : "LIVRE");

export async function situacaoPadraoVenda(tx: Tx | typeof prisma = prisma) {
  const s = (await tx.situacaoVendaConfig.findFirst({ where: { padrao: true } })) ?? (await tx.situacaoVendaConfig.findFirst({ orderBy: { ordem: "asc" } }));
  if (!s) throw new PedidoError("Cadastre ao menos uma situação de venda");
  return s;
}
/** Situação que corresponde a um estado antigo (PDV e funções antigas). */
export async function situacaoDoEstado(tx: Tx, s: SituacaoVenda) {
  if (s === "CONCLUIDA") {
    const p = await tx.situacaoVendaConfig.findFirst({ where: { padrao: true, estoque: "LANCAR" } });
    if (p) return p;
  }
  const estoque: EstoqueSituacao = s === "CONCLUIDA" ? "LANCAR" : s === "ABERTA" ? "RESERVAR" : "NAO";
  return tx.situacaoVendaConfig.findFirst({ where: { estoque, ...(s === "CONCLUIDA" ? { financeiro: true } : {}) }, orderBy: { ordem: "asc" } });
}

export async function travar(tx: Tx, vendaId: string) {
  const [v] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Venda" WHERE id = ${vendaId} FOR NO KEY UPDATE`;
  if (!v) throw new PedidoError("Venda não encontrada");
  return tx.venda.findUniqueOrThrow({ where: { id: vendaId }, include: { situacaoCfg: true } });
}

const itensDoc = (tx: Tx, vendaId: string) => async () =>
  (await tx.vendaItem.findMany({ where: { vendaId } })).map((i) => ({ id: i.id, produtoId: i.produtoId, quantidade: Number(i.quantidade) }));

/** Lança as parcelas da venda em contas a receber (pendentes; a baixa é no financeiro ou na conciliação). */
async function lancarFinanceiro(tx: Tx, vendaId: string) {
  const v = await tx.venda.findUniqueOrThrow({ where: { id: vendaId }, include: { parcelas: { orderBy: { numero: "asc" } } } });
  if (!(Number(v.total) > 0)) return; // venda sem valor (garantia, cortesia) não gera conta a receber de R$ 0,00
  await garantirPadroes(tx);
  const centro = await centroPorNome(tx, v.centroCusto);
  const rec = await receitaDocumento(tx, Number(v.totalProdutos), Number(v.totalServicos));
  const parcelas = v.parcelas.length ? v.parcelas : [{ numero: 1, vencimento: v.data, valor: v.total, formaPagamentoId: v.formaPagamentoId, bandeira: null, vezes: null }];
  for (const p of parcelas) {
    const l = await tx.lancamento.create({
      data: {
        tipo: "RECEBER", descricao: parcelas.length > 1 ? `Venda de nº ${v.numero} (${p.numero}/${parcelas.length})` : `Venda de nº ${v.numero}`,
        pessoaId: v.clienteId, categoriaId: rec.categoriaId, formaPagamentoId: p.formaPagamentoId ?? v.formaPagamentoId, valor: p.valor,
        vencimento: p.vencimento, competencia: diaSP(v.data), parcela: p.numero, totalParcelas: parcelas.length, origemTipo: "VENDA", origemId: v.id, centroCustoId: centro, empresaId: v.empresaId,
        rateio: { create: rec.rateio },
      },
    });
    await taxaDaParcela(tx, l, p);
  }
}

/**
 * Venda migrada do Gestão Click já concretizada: a baixa foi feita lá (o saldo do backup já vem descontado),
 * então aqui não há movimento para estornar. Ao sair do "lançado", devolve as peças com uma entrada de ajuste
 * e a venda passa a ser tratada como "livre". Retorna o estado efetivo.
 */
async function estadoEfetivo(tx: Tx, vendaId: string, estado: EstadoEstoque, usuarioId?: string): Promise<EstadoEstoque> {
  if (estado !== "BAIXADO") return estado;
  const v = await tx.venda.findUniqueOrThrow({ where: { id: vendaId }, select: { idLegado: true, numero: true, itens: { select: { produtoId: true, quantidade: true, custoUnit: true, produto: { select: { controlaEstoque: true, localPadraoId: true } } } } } });
  if (!v.idLegado) return estado;
  if (await tx.movimentoEstoque.count({ where: { origemTipo: "VENDA", origemId: vendaId } })) return estado;
  for (const i of v.itens) {
    if (!i.produto.controlaEstoque) continue;
    const localId = await localDaLoja(tx, i.produto.localPadraoId); // volta para a loja, nunca para o carro
    await entrada(tx, { produtoId: i.produtoId, localId, quantidade: Number(i.quantidade), custoUnit: Number(i.custoUnit), origemTipo: "AJUSTE", origemId: vendaId, observacao: `Venda ${v.numero} migrada do Gestão Click: peças voltam ao estoque`, usuarioId });
  }
  return "LIVRE";
}

/**
 * Aplica a passagem de uma situação para outra: estoque (reserva/baixa/estorno) e financeiro.
 * `refazerItens` roda entre a liberação e a nova aplicação (edição dos produtos).
 */
export async function aplicar(tx: Tx, vendaId: string, de: { estado: EstadoEstoque; financeiro: boolean }, para: SituacaoVendaConfig,
  opts: { refazerItens?: () => Promise<void>; refazerFinanceiro?: boolean; permitirNegativo?: boolean; forcar?: boolean; usuarioId?: string; usuarioNome?: string }) {
  const cancelando = enumDe(para.estoque) === "CANCELADA";
  const venda = await tx.venda.findUniqueOrThrow({ where: { id: vendaId }, select: { situacao: true, numero: true } });
  // venda nova nasce com situacao CANCELADA provisória: só confere ao cancelar uma venda que existia ativa
  if (cancelando && venda.situacao !== "CANCELADA") await conferirCancelamento(tx, vendaId, !!opts.forcar);
  const temLanc = await temContas(tx, "VENDA", vendaId);
  if (temLanc && (!para.financeiro || opts.refazerFinanceiro)) await cancelarRecebimentos(tx, "VENDA", vendaId, opts.forcar);
  const novo = estadoDe(para.estoque);
  if (opts.refazerItens || novo !== de.estado) de = { ...de, estado: await estadoEfetivo(tx, vendaId, de.estado, opts.usuarioId) };
  if (opts.refazerItens) {
    await transicionarEstoque(tx, "VENDA", vendaId, de.estado, "LIVRE", itensDoc(tx, vendaId), opts);
    await opts.refazerItens();
    await transicionarEstoque(tx, "VENDA", vendaId, "LIVRE", novo, itensDoc(tx, vendaId), opts);
  } else {
    await transicionarEstoque(tx, "VENDA", vendaId, de.estado, novo, itensDoc(tx, vendaId), opts);
  }
  const aindaTem = await temContas(tx, "VENDA", vendaId); // conta agrupada no financeiro também conta (não lança de novo)
  if (para.financeiro && !aindaTem) await lancarFinanceiro(tx, vendaId);
  await tx.venda.update({ where: { id: vendaId }, data: { situacaoId: para.id, situacao: enumDe(para.estoque) } });
  // cancelada: o orçamento que gerou a venda fica livre para gerar venda ou OS de novo
  if (cancelando) await liberarOrcamentos(tx, { vendaId }, `Venda nº ${venda.numero} cancelada`, opts.usuarioNome);
  // loja de veículos: a proposta que virou esta venda volta a ficar aprovada
  if (cancelando) await liberarNegociacaoDaVenda(tx, vendaId);
}

/** Impede cancelar o que não dá para desfazer pelo ERP (nota autorizada, troca/devolução, recebimento conciliado). */
async function conferirCancelamento(tx: Tx, vendaId: string, estornarPagos: boolean) {
  if (await tx.devolucao.count({ where: { vendaId } })) throw new PedidoError("A venda tem trocas ou devoluções: não dá para cancelar");
  const notas = await tx.notaFiscal.count({ where: { origemTipo: "VENDA", origemId: vendaId, status: { in: ["AUTORIZADA", "ENVIADA"] } } });
  if (notas) throw new PedidoError("A venda tem nota fiscal autorizada: cancele a nota antes (aba Notas fiscais)");
  const lancs = await tx.lancamento.findMany({ where: { origemTipo: "VENDA", origemId: vendaId }, select: { id: true, pagoEm: true, transacaoId: true, compensado: true } });
  const ids = lancs.map((l) => l.id);
  const conciliados = lancs.filter((l) => l.transacaoId).length + (ids.length ? await tx.transacaoPagSeguro.count({ where: { lancamentoId: { in: ids } } }) : 0);
  if (conciliados) throw new PedidoError("O recebimento desta venda já foi conciliado com o extrato (banco ou PagSeguro): desfaça a conciliação antes de cancelar");
  // troca / permuta não é dinheiro recebido: a compensação se desfaz sozinha com o cancelamento
  const pagos = lancs.filter((l) => l.pagoEm && !l.compensado).length;
  if (pagos && !estornarPagos) throw new PedidoError(`A venda tem ${pagos === 1 ? "uma conta já recebida" : `${pagos} contas já recebidas`}. Use Editar ▾ › Cancelar venda e marque "Estornar o que já foi recebido".`);
}

/** Cadastra ou altera o pedido inteiro (todos os blocos do formulário), numa transação. */
export async function salvarPedido(d: DadosPedido, u: Usuario, id?: string, opts: { permitirNegativo?: boolean; forcar?: boolean; orcamentoNumero?: number } = {}) {
  if (!t(d.clienteId)) throw new PedidoError("Informe o cliente");
  if (!t(d.data)) throw new PedidoError("Informe a data");
  if (!t(d.canal)) throw new PedidoError("Informe o canal de venda");
  const { linhas: produtos, erro } = linhasProdutos(d.produtos);
  if (erro) throw new PedidoError(erro);
  const servicos = d.servicos.filter((l) => l.servicoId);
  if (!produtos.length && !servicos.length) throw new PedidoError("Adicione ao menos um produto ou serviço");
  // item avulso aponta para o produto de sistema (sem estoque) e guarda a descrição digitada
  if (produtos.some((l) => l.avulso)) {
    const avulsoId = await produtoAvulsoId(prisma);
    for (const l of produtos) if (l.avulso) l.produtoId = avulsoId;
  }
  const descr = (l: { avulso?: boolean; nome: string }) => (l.avulso ? l.nome.trim() : null);
  for (const l of [...produtos, ...servicos]) if (!(n(l.quantidade) > 0)) throw new PedidoError(`Informe a quantidade de ${l.nome || "todos os itens"}`);
  const tot = totais({ ...d, produtos, servicos });
  if (tot.total < 0) throw new PedidoError("O desconto é maior que o valor da venda");

  let parcelas: { numero: number; vencimento: Date; valor: Prisma.Decimal; formaPagamentoId: string | null; observacao: string | null; bandeira: string | null; vezes: number | null }[];
  if (d.condicao === "PARCELADO") {
    if (!d.parcelas.length) throw new PedidoError("Clique em Gerar parcelas");
    const soma = d.parcelas.reduce((s, p) => s + n(p.valor), 0);
    if (Math.abs(soma - tot.total) > 0.009) throw new PedidoError(`A soma das parcelas (${soma.toFixed(2)}) não fecha com o total (${tot.total.toFixed(2)}). Gere as parcelas de novo.`);
    parcelas = d.parcelas.map((p, i) => {
      if (!t(p.vencimento)) throw new PedidoError(`Informe o vencimento da parcela ${i + 1}`);
      return { numero: i + 1, vencimento: parseDia(p.vencimento), valor: D(n(p.valor)), formaPagamentoId: t(p.formaPagamentoId) ?? t(d.formaPagamentoId), observacao: t(p.observacao), ...cartao(p.bandeira, p.vezes) };
    });
  } else {
    parcelas = [{ numero: 1, vencimento: dia(d.vencimento) ?? parseDia(d.data), valor: D(tot.total), formaPagamentoId: t(d.formaPagamentoId), observacao: null, ...cartao(d.bandeira, d.vezes) }];
  }

  const dados = {
    tipo: produtos.length ? ("PEDIDO" as const) : ("SERVICO" as const), clienteId: d.clienteId, vendedorId: t(d.vendedorId),
    data: new Date(`${d.data}T12:00:00-03:00`), prazoEntrega: dia(d.prazoEntrega), canal: d.canal, centroCusto: t(d.centroCusto),
    transportadoraId: t(d.transportadoraId), frete: D(tot.frete), mostrarEntrega: d.mostrarEntrega, enderecoEntregaId: d.mostrarEntrega ? t(d.enderecoEntregaId) : null,
    freteServicoId: Math.trunc(n(d.freteServicoId ?? "")) || null, freteServicoNome: t(d.freteServicoNome), fretePrazoDias: Math.trunc(n(d.fretePrazoDias ?? "")) || null,
    totalProdutos: D(tot.produtos), totalServicos: D(tot.servicos), desconto: D(tot.desconto), descontoPercentual: d.descontoPct ? new Prisma.Decimal(n(d.desconto)) : null,
    total: D(tot.total), condicao: d.condicao, formaPagamentoId: t(d.formaPagamentoId), intervaloDias: Math.trunc(n(d.intervaloDias)) || 30,
    observacoes: t(d.observacoes), observacaoInterna: t(d.observacaoInterna), camposExtras: (d.camposExtras ?? {}) as Prisma.InputJsonValue,
  };
  const chave = (produtoId: string, descricao: string | null) => `${produtoId}~${descricao ?? ""}`;
  const assinaturaItens = (l: { produtoId: string; descricao: string | null; quantidade: number }[]) => l.map((x) => `${chave(x.produtoId, x.descricao)}:${x.quantidade}`).sort().join("|");
  const novosItens = produtos.map((l) => ({ produtoId: l.produtoId, descricao: descr(l), quantidade: n(l.quantidade) }));
  const assinaturaFin = (total: number, ps: { vencimento: Date; valor: Prisma.Decimal; formaPagamentoId: string | null; bandeira?: string | null; vezes?: number | null }[]) =>
    `${total.toFixed(2)}#${ps.map((p) => `${p.vencimento.toISOString().slice(0, 10)}:${Number(p.valor).toFixed(2)}:${p.formaPagamentoId ?? ""}:${p.bandeira ?? ""}:${p.vezes ?? ""}`).join("|")}`;

  return prisma.$transaction(async (tx) => {
    const custos = new Map((await tx.produto.findMany({ where: { id: { in: produtos.map((p) => p.produtoId) } }, select: { id: true, custo: true } })).map((p) => [p.id, p.custo]));
    const criarItens = async (vendaId: string) => {
      await tx.vendaItem.deleteMany({ where: { vendaId } });
      await tx.vendaItemServico.deleteMany({ where: { vendaId } });
      for (const [i, l] of produtos.entries())
        await tx.vendaItem.create({ data: { vendaId, ordem: i, produtoId: l.produtoId, descricao: descr(l), detalhes: t(l.detalhes), quantidade: new Prisma.Decimal(n(l.quantidade)), tipoValorId: t(l.tipoValorId), valorUnit: D(n(l.valorUnit)), custoUnit: custos.get(l.produtoId) ?? 0, desconto: D(descontoLinha(n(l.quantidade) * n(l.valorUnit), l.desconto, l.descontoPct)), subtotal: D(subtotalProduto(l)) } });
      await tx.vendaItemServico.createMany({ data: servicos.map((l, i) => ({ vendaId, ordem: i, servicoId: l.servicoId, detalhes: t(l.detalhes), quantidade: new Prisma.Decimal(n(l.quantidade)), valorUnit: D(n(l.valorUnit)), desconto: D(descontoLinha(n(l.quantidade) * n(l.valorUnit), l.desconto, l.descontoPct)), subtotal: D(subtotalServico(l)) })) });
    };
    const para = t(d.situacaoId) ? await tx.situacaoVendaConfig.findUniqueOrThrow({ where: { id: d.situacaoId } }) : await situacaoPadraoVenda(tx);
    const numeroInformado = Math.trunc(n(d.numero));

    if (id) {
      const atual = await travar(tx, id);
      if (atual.tipo === "BALCAO") throw new PedidoError("Venda de balcão não é editada pelo formulário");
      if (atual.situacaoCfg && !atual.situacaoCfg.permiteEdicao) throw new PedidoError(`Vendas na situação "${atual.situacaoCfg.nome}" não podem ser editadas`);
      if (u.papel && atual.situacaoCfg?.bloqueados.includes(u.papel) && atual.situacaoId !== para.id) throw new PedidoError(`Seu grupo não pode trocar a situação "${atual.situacaoCfg.nome}"`);
      const numero = numeroInformado > 0 ? numeroInformado : atual.numero;
      if (numero !== atual.numero && (await numeroEmUso(tx.venda, numero, atual.empresaId))) throw new PedidoError(`Já existe a venda nº ${numero}`);
      const existentes = await tx.vendaItem.findMany({ where: { vendaId: id } });
      const antigas = await tx.vendaParcela.findMany({ where: { vendaId: id }, orderBy: { numero: "asc" } });
      const mudouItens = assinaturaItens(existentes.map((e) => ({ produtoId: e.produtoId, descricao: e.descricao, quantidade: Number(e.quantidade) }))) !== assinaturaItens(novosItens);
      const mudouFin = assinaturaFin(Number(atual.total), antigas) !== assinaturaFin(tot.total, parcelas);
      await tx.venda.update({ where: { id }, data: { ...dados, numero } });
      await tx.vendaParcela.deleteMany({ where: { vendaId: id } });
      await tx.vendaParcela.createMany({ data: parcelas.map((p) => ({ ...p, vendaId: id })) });
      const de = { estado: atual.situacaoCfg ? estadoDe(atual.situacaoCfg.estoque) : estadoDoEnum(atual.situacao), financeiro: !!atual.situacaoCfg?.financeiro };
      if (mudouItens) await aplicar(tx, id, de, para, { ...opts, usuarioId: u.id || undefined, usuarioNome: u.nome, refazerFinanceiro: mudouFin, refazerItens: () => criarItens(id) });
      else {
        // mesmos produtos e quantidades: troca valores sem mexer nas reservas/baixas
        const porProduto = new Map(existentes.map((e) => [chave(e.produtoId, e.descricao), e]));
        for (const [i, l] of produtos.entries()) {
          const e = porProduto.get(chave(l.produtoId, descr(l)));
          if (e) await tx.vendaItem.update({ where: { id: e.id }, data: { ordem: i, detalhes: t(l.detalhes), tipoValorId: t(l.tipoValorId), valorUnit: D(n(l.valorUnit)), desconto: D(descontoLinha(n(l.quantidade) * n(l.valorUnit), l.desconto, l.descontoPct)), subtotal: D(subtotalProduto(l)) } });
        }
        await tx.vendaItemServico.deleteMany({ where: { vendaId: id } });
        await tx.vendaItemServico.createMany({ data: servicos.map((l, i) => ({ vendaId: id, ordem: i, servicoId: l.servicoId, detalhes: t(l.detalhes), quantidade: new Prisma.Decimal(n(l.quantidade)), valorUnit: D(n(l.valorUnit)), desconto: D(descontoLinha(n(l.quantidade) * n(l.valorUnit), l.desconto, l.descontoPct)), subtotal: D(subtotalServico(l)) })) });
        await aplicar(tx, id, de, para, { ...opts, usuarioId: u.id || undefined, usuarioNome: u.nome, refazerFinanceiro: mudouFin });
      }
      // cliente trocado: as contas em aberto (sem boleto registrado) passam para o cliente novo
      let avisoCliente = "";
      if (atual.clienteId !== d.clienteId) {
        const ficaram = await trocarClienteDasContas(tx, "VENDA", id, d.clienteId);
        avisoCliente = ficaram ? ` (cliente trocado; ${ficaram} conta(s) com boleto já registrado ficaram no cliente anterior: cancele o boleto para emitir outro)` : " (cliente trocado também nas contas a receber)";
      }
      await tx.vendaHistorico.create({ data: { vendaId: id, descricao: (atual.situacaoId !== para.id ? `Venda alterada e levada para "${para.nome}"` : "Venda alterada") + avisoCliente, situacao: para.nome, usuarioNome: u.nome } });
      return tx.venda.findUniqueOrThrow({ where: { id } });
    }

    let numero = numeroInformado;
    if (numero > 0) {
      if (await numeroEmUso(tx.venda, numero)) throw new PedidoError(`Já existe a venda nº ${numero}`);
      await subirSequencia(tx, await chaveDoc("VENDA"), numero);
    } else {
      numero = await proximoDocLivre(tx, tx.venda, "VENDA");
    }
    const v = await tx.venda.create({ data: { ...dados, numero, situacao: "CANCELADA", situacaoId: para.id, criadoPorId: u.id || null, parcelas: { create: parcelas } } });
    await criarItens(v.id);
    await aplicar(tx, v.id, { estado: "LIVRE", financeiro: false }, para, { ...opts, usuarioId: u.id || undefined, usuarioNome: u.nome });
    await tx.vendaHistorico.create({ data: { vendaId: v.id, descricao: opts.orcamentoNumero ? `A venda foi gerada do orçamento nº ${opts.orcamentoNumero}` : "A venda foi cadastrada no sistema", situacao: para.nome, usuarioNome: u.nome } });
    return tx.venda.findUniqueOrThrow({ where: { id: v.id } });
  }, { timeout: 30000 });
}

export async function proximoNumeroVenda() {
  const [s, m] = await Promise.all([prisma.sequencia.findUnique({ where: { chave: await chaveDoc("VENDA") } }), prisma.venda.aggregate({ _max: { numero: true } })]);
  return Math.max(s?.valor ?? 0, m._max.numero ?? 0) + 1;
}

/** Troca a situação (estoque e financeiro seguem a nova situação). */
export async function alterarSituacaoPedido(id: string, situacaoId: string, u: Usuario, opts: { observacao?: string; forcar?: boolean; permitirNegativo?: boolean } = {}) {
  return prisma.$transaction(async (tx) => {
    const v = await travar(tx, id);
    if (u.papel && v.situacaoCfg?.bloqueados.includes(u.papel)) throw new PedidoError(`Seu grupo não pode trocar a situação "${v.situacaoCfg.nome}"`);
    const para = await tx.situacaoVendaConfig.findUniqueOrThrow({ where: { id: situacaoId } });
    if (v.situacaoId === para.id) return { para };
    await aplicar(tx, id, { estado: v.situacaoCfg ? estadoDe(v.situacaoCfg.estoque) : estadoDoEnum(v.situacao), financeiro: !!v.situacaoCfg?.financeiro }, para, { ...opts, usuarioId: u.id || undefined, usuarioNome: u.nome });
    await tx.vendaHistorico.create({ data: { vendaId: id, descricao: opts.observacao?.trim() || `Situação alterada para "${para.nome}"`, situacao: para.nome, usuarioNome: u.nome } });
    return { para };
  }, { timeout: 30000 });
}

/**
 * Cancela uma venda do PDV (balcão) já concretizada: devolve o estoque e estorna os recebimentos que o caixa
 * lançou como pagos (dinheiro, PIX, cartão). Não cancela se a NFC-e/NF-e estiver autorizada, se houver troca ou
 * devolução, ou se algum recebimento já foi conciliado com o extrato do banco ou do PagSeguro.
 */
export async function cancelarVendaBalcao(id: string, u: Usuario, opts: { motivo?: string } = {}) {
  return prisma.$transaction(async (tx) => {
    const v = await travar(tx, id);
    if (v.tipo !== "BALCAO") throw new PedidoError("Só vendas do PDV (balcão) são canceladas por aqui: use Alterar situação");
    if (v.situacao === "CANCELADA") throw new PedidoError(`A venda nº ${v.numero} já está cancelada`);
    if (await tx.devolucao.count({ where: { vendaId: id } })) throw new PedidoError("A venda tem trocas ou devoluções: não dá para cancelar");
    const notas = await tx.notaFiscal.count({ where: { origemTipo: "VENDA", origemId: id, status: { in: ["AUTORIZADA", "ENVIADA"] } } });
    if (notas) throw new PedidoError("A venda tem nota fiscal autorizada: cancele a nota antes (aba Notas fiscais)");
    const lancs = await tx.lancamento.findMany({ where: { origemTipo: "VENDA", origemId: id }, select: { id: true, valor: true, pagoEm: true, transacaoId: true, compensado: true } });
    const ids = lancs.map((l) => l.id);
    const conciliados = lancs.filter((l) => l.transacaoId).length
      + (ids.length ? await tx.transacaoPagSeguro.count({ where: { lancamentoId: { in: ids } } }) : 0);
    if (conciliados) throw new PedidoError("O recebimento desta venda já foi conciliado com o extrato (banco ou PagSeguro): desfaça a conciliação antes de cancelar");
    const para = await situacaoDoEstado(tx, "CANCELADA");
    if (!para) throw new PedidoError("Cadastre uma situação de venda que não lance estoque (ex.: Cancelada)");
    const estornado = lancs.filter((l) => l.pagoEm && !l.compensado).reduce((s, l) => s + Number(l.valor), 0);
    await aplicar(tx, id, { estado: v.situacaoCfg ? estadoDe(v.situacaoCfg.estoque) : estadoDoEnum(v.situacao), financeiro: !!v.situacaoCfg?.financeiro }, para, { forcar: true, usuarioId: u.id || undefined, usuarioNome: u.nome });
    const fmt = (x: number) => x.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    const motivo = opts.motivo?.trim();
    await tx.vendaHistorico.create({ data: {
      vendaId: id, situacao: para.nome, usuarioNome: u.nome,
      descricao: `Venda do PDV cancelada${estornado ? `; recebimento de ${fmt(estornado)} estornado` : ""}; produtos voltaram ao estoque${motivo ? `. Motivo: ${motivo}` : ""}`,
    } });
    return { numero: v.numero, estornado, situacao: para.nome };
  }, { timeout: 30000 });
}

export type PreviaCancelamento = { numero: number; balcao: boolean; desfazer: string[]; avisos: string[]; bloqueios: string[]; recebido: number };

/** Tudo o que o cancelamento desfaz, para mostrar na confirmação. */
export async function previaCancelamento(id: string): Promise<PreviaCancelamento> {
  const v = await prisma.venda.findUniqueOrThrow({
    where: { id },
    include: { situacaoCfg: true, itens: { select: { produto: { select: { controlaEstoque: true } } } }, envios: { select: { servicoNome: true, situacao: true } } },
  });
  const brl = (x: number) => x.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const balcao = v.tipo === "BALCAO";
  const desfazer: string[] = [], avisos: string[] = [], bloqueios: string[] = [];
  if (v.situacao === "CANCELADA") bloqueios.push(`A venda nº ${v.numero} já está cancelada`);
  if (await prisma.devolucao.count({ where: { vendaId: id } })) bloqueios.push("A venda tem trocas ou devoluções: não dá para cancelar");
  const notas = await prisma.notaFiscal.findMany({ where: { origemTipo: "VENDA", origemId: id, status: { in: ["AUTORIZADA", "ENVIADA"] } }, select: { numero: true } });
  if (notas.length) bloqueios.push(`Nota fiscal ${notas.map((n) => `nº ${n.numero}`).join(", ")} autorizada: cancele a nota antes (aba Notas fiscais)`);

  const lancs = await prisma.lancamento.findMany({ where: { origemTipo: "VENDA", origemId: id }, select: { id: true, valor: true, pagoEm: true, transacaoId: true, compensado: true, boletos: { select: { situacao: true } } } });
  const ids = lancs.map((l) => l.id);
  if (lancs.some((l) => l.transacaoId) || (ids.length && (await prisma.transacaoPagSeguro.count({ where: { lancamentoId: { in: ids } } }))))
    bloqueios.push("O recebimento já foi conciliado com o extrato (banco ou PagSeguro): desfaça a conciliação antes de cancelar");
  const agrupada = await tituloAgrupado("VENDA", id);
  if (agrupada) bloqueios.push(agrupada);
  const abertos = lancs.filter((l) => !l.pagoEm), pagos = lancs.filter((l) => l.pagoEm && !l.compensado), trocas = lancs.filter((l) => l.compensado);
  const soma = (ls: typeof lancs) => ls.reduce((s, l) => s + Number(l.valor), 0);
  if (abertos.length) desfazer.push(`Exclui ${abertos.length === 1 ? "a conta a receber em aberto" : `as ${abertos.length} contas a receber em aberto`} (${brl(soma(abertos))}) do financeiro`);
  const boletos = lancs.flatMap((l) => l.boletos).filter((b) => BOLETOS_ATIVOS.includes(b.situacao)).length;
  if (boletos) desfazer.push(`Cancela ${boletos === 1 ? "o boleto" : `os ${boletos} boletos`} no Banco Inter`);
  if (trocas.length) {
    desfazer.push(`Desfaz a troca / permuta de ${brl(soma(trocas))}: sai a conta a receber e a conta a pagar do bem recebido`);
    avisos.push("O bem recebido na troca não volta sozinho: devolva ao cliente e, se já entrou no estoque, acerte o estoque");
  }
  if (pagos.length) desfazer.push(`Estorna ${pagos.length === 1 ? "o recebimento" : `os ${pagos.length} recebimentos`} de ${brl(soma(pagos))}${balcao ? " do financeiro e do caixa" : " do financeiro"}: devolva o valor ao cliente`);

  const estado = v.situacaoCfg ? estadoDe(v.situacaoCfg.estoque) : estadoDoEnum(v.situacao);
  const comEstoque = v.itens.filter((i) => i.produto.controlaEstoque).length;
  if (estado === "RESERVADO") {
    const reservas = await prisma.reserva.count({ where: { origemTipo: "VENDA", origemId: id, status: "ATIVA" } });
    if (reservas) desfazer.push(`Libera a reserva de ${comEstoque || reservas} produto(s) no estoque`);
  } else if (estado === "BAIXADO" && comEstoque) desfazer.push(`Devolve ao estoque ${comEstoque === 1 ? "o produto que saiu" : `os ${comEstoque} produtos que saíram`}`);
  desfazer.push(...(await previaOrcamentos({ vendaId: id })));

  const etiquetas = v.envios.filter((e) => !["CARRINHO", "CANCELADA", "ERRO"].includes(e.situacao));
  if (etiquetas.length) avisos.push(`Etiqueta de frete comprada (${etiquetas.map((e) => e.servicoNome).join(", ")}): cancele no Melhor Envio pela aba Entrega`);
  const contrato = await prisma.contratoCobranca.findUnique({ where: { vendaId: id }, select: { referencia: true, contrato: { select: { numero: true } } } });
  if (contrato) avisos.push(`A venda é a cobrança ${contrato.referencia} do contrato nº ${contrato.contrato.numero}: ela não é gerada de novo sozinha`);
  const mkt = await prisma.pedidoMarketplace.findUnique({ where: { vendaId: id }, select: { externoId: true } });
  if (mkt) avisos.push(`Pedido ${mkt.externoId} do marketplace: cancele também lá`);
  return { numero: v.numero, balcao, desfazer, avisos, bloqueios, recebido: soma(pagos) };
}

/**
 * Cancela a venda desfazendo os vínculos: contas a receber (e boletos), estoque (reservas ou baixa), orçamento de origem.
 * Recebimento já baixado só é estornado com `estornarPagos` (o PDV sempre estorna o que o caixa recebeu).
 */
export async function cancelarVenda(id: string, u: Usuario, opts: { motivo?: string; estornarPagos?: boolean } = {}) {
  const atual = await prisma.venda.findUniqueOrThrow({ where: { id }, select: { tipo: true, situacao: true } });
  if (atual.tipo === "BALCAO" && atual.situacao === "CONCLUIDA") return cancelarVendaBalcao(id, u, opts);
  return prisma.$transaction(async (tx) => {
    const v = await travar(tx, id);
    if (v.situacao === "CANCELADA") throw new PedidoError(`A venda nº ${v.numero} já está cancelada`);
    if (u.papel && v.situacaoCfg?.bloqueados.includes(u.papel)) throw new PedidoError(`Seu grupo não pode trocar a situação "${v.situacaoCfg.nome}"`);
    const para = await situacaoDoEstado(tx, "CANCELADA");
    if (!para) throw new PedidoError("Cadastre uma situação de venda que não lance estoque (ex.: Cancelada)");
    const estornado = (await tx.lancamento.findMany({ where: { origemTipo: "VENDA", origemId: id, pagoEm: { not: null }, compensado: false }, select: { valor: true } })).reduce((s, l) => s + Number(l.valor), 0);
    await aplicar(tx, id, { estado: v.situacaoCfg ? estadoDe(v.situacaoCfg.estoque) : estadoDoEnum(v.situacao), financeiro: !!v.situacaoCfg?.financeiro }, para, { forcar: !!opts.estornarPagos, permitirNegativo: true, usuarioId: u.id || undefined, usuarioNome: u.nome });
    const fmt = (x: number) => x.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    const motivo = opts.motivo?.trim();
    await tx.vendaHistorico.create({ data: {
      vendaId: id, situacao: para.nome, usuarioNome: u.nome,
      descricao: `Venda cancelada; vínculos desfeitos (financeiro, estoque e orçamento)${estornado ? `; recebimento de ${fmt(estornado)} estornado` : ""}${motivo ? `. Motivo: ${motivo}` : ""}`,
    } });
    return { numero: v.numero, estornado, situacao: para.nome };
  }, { timeout: 30000 });
}

/** Excluir: devolve o estoque, apaga as contas a receber em aberto e a venda. */
export async function excluirPedido(id: string, opts: { forcar?: boolean } = {}) {
  return prisma.$transaction(async (tx) => {
    const v = await travar(tx, id);
    if (await tx.devolucao.count({ where: { vendaId: id } })) throw new PedidoError("A venda tem trocas ou devoluções: cancele em vez de excluir");
    const notas = await tx.notaFiscal.count({ where: { origemTipo: "VENDA", origemId: id, status: { in: ["AUTORIZADA", "ENVIADA"] } } });
    if (notas) throw new PedidoError("A venda tem nota fiscal autorizada: cancele a nota antes");
    await cancelarRecebimentos(tx, "VENDA", id, opts.forcar);
    await transicionarEstoque(tx, "VENDA", id, await estadoEfetivo(tx, id, v.situacaoCfg ? estadoDe(v.situacaoCfg.estoque) : estadoDoEnum(v.situacao)), "LIVRE", itensDoc(tx, id));
    await tx.anexo.deleteMany({ where: { entidade: "VENDA", entidadeId: id } });
    await tx.anotacao.deleteMany({ where: { entidade: "VENDA", entidadeId: id } });
    await liberarOrcamentos(tx, { vendaId: id }, `Venda nº ${v.numero} excluída`);
    await liberarNegociacaoDaVenda(tx, id);
    await tx.venda.delete({ where: { id } });
    return v.numero;
  }, { timeout: 30000 });
}

/** "Gerar cópia": novo pedido com os mesmos itens, na situação padrão. */
export async function clonarPedido(id: string, u: Usuario) {
  const v = await prisma.venda.findUniqueOrThrow({ where: { id }, include: { itens: { include: { produto: true }, orderBy: { ordem: "asc" } }, servicos: { include: { servico: true }, orderBy: { ordem: "asc" } }, parcelas: { orderBy: { numero: "asc" } } } });
  const hoje = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  const f = (x: Prisma.Decimal | number) => Number(x).toFixed(2).replace(".", ",");
  const aberta = await prisma.situacaoVendaConfig.findFirst({ where: { estoque: "RESERVAR" }, orderBy: { ordem: "asc" } });
  return salvarPedido({
    tipo: v.tipo === "SERVICO" ? "SERVICO" : "PRODUTO", numero: "", clienteId: v.clienteId ?? "", clienteNome: "", data: hoje, validade: "", vendedorId: v.vendedorId ?? "",
    prazoEntrega: "", aosCuidados: "", canal: v.canal, centroCusto: v.centroCusto ?? "", introducao: "", situacaoId: aberta?.id ?? "",
    produtos: v.itens.map((i) => ({ produtoId: i.produtoId, avulso: !!i.descricao, nome: i.descricao ?? i.produto.nome, codigo: i.produto.codigo, unidade: i.produto.unidade, detalhes: i.detalhes ?? "", quantidade: String(Number(i.quantidade)), tipoValorId: i.tipoValorId ?? "", valorUnit: f(i.valorUnit), desconto: f(i.desconto), descontoPct: false })),
    servicos: v.servicos.map((i) => ({ servicoId: i.servicoId, nome: i.servico.nome, codigo: i.servico.codigo, detalhes: i.detalhes ?? "", quantidade: String(Number(i.quantidade)), valorUnit: f(i.valorUnit), desconto: f(i.desconto), descontoPct: false })),
    transportadoraId: v.transportadoraId ?? "", transportadoraNome: "", frete: f(v.frete), mostrarEntrega: v.mostrarEntrega, enderecoEntregaId: v.enderecoEntregaId ?? "",
    desconto: f(v.desconto), descontoPct: false, exibirTotal: true, gerarCondicoes: true, condicao: "AVISTA", formaPagamentoId: v.formaPagamentoId ?? "", vencimento: hoje,
    intervaloDias: String(v.intervaloDias), numParcelas: "1", primeiraParcela: hoje, parcelas: [], observacoes: v.observacoes ?? "", observacaoInterna: v.observacaoInterna ?? "",
    camposExtras: (v.camposExtras ?? {}) as Record<string, string>,
  }, u);
}

// ---------- trocas e devoluções

/** Quanto de cada item já voltou em trocas/devoluções anteriores. */
export async function devolvidoPorItem(vendaId: string, tx: Tx | typeof prisma = prisma) {
  const l = await tx.devolucaoItem.groupBy({ by: ["vendaItemId"], where: { devolucao: { vendaId } }, _sum: { quantidade: true } });
  return new Map(l.map((x) => [x.vendaItemId, Number(x._sum.quantidade ?? 0)]));
}

/**
 * Registra a troca ou devolução: os produtos voltam ao estoque (no local de onde saíram).
 * Troca gera vale-compras; devolução gera conta a pagar ao cliente (Devoluções de vendas).
 */
export async function registrarDevolucao(args: { vendaId: string; tipo: "DEVOLUCAO" | "TROCA"; itens: { vendaItemId: string; quantidade: number }[]; observacao?: string }, u: Usuario) {
  const itens = args.itens.filter((i) => i.quantidade > 0);
  if (!itens.length) throw new PedidoError("Informe a quantidade devolvida de ao menos um produto");
  return prisma.$transaction(async (tx) => {
    const v = await tx.venda.findUniqueOrThrow({ where: { id: args.vendaId }, include: { itens: true } });
    if (v.situacao !== "CONCLUIDA") throw new PedidoError("Só volta para a loja o que saiu do estoque: a venda precisa estar concretizada");
    const ja = await devolvidoPorItem(v.id, tx);
    // o desconto geral vale para a venda toda (peças + serviços): a peça devolvida leva só a parte dela
    const bruto = v.itens.reduce((s, i) => s + Number(i.subtotal), 0) + Number(v.totalServicos);
    const fatorDesconto = bruto > 0 ? 1 - Number(v.desconto) / bruto : 1;
    let total = 0;
    const linhas = [];
    for (const d of itens) {
      const it = v.itens.find((i) => i.id === d.vendaItemId);
      if (!it) throw new PedidoError("Item não pertence à venda");
      const resta = Number(it.quantidade) - (ja.get(it.id) ?? 0);
      if (d.quantidade > resta + 1e-9) throw new PedidoError(`Só restam ${resta} unidade(s) para devolver deste produto`);
      const unit = Math.round((Number(it.subtotal) / Number(it.quantidade)) * fatorDesconto * 100) / 100;
      const tl = Math.round(unit * d.quantidade * 100) / 100;
      total += tl;
      linhas.push({ it, quantidade: d.quantidade, unit, tl });
    }
    total = Math.round(total * 100) / 100;
    const numero = await proximoDoc(tx, "DEVOLUCAO", v.empresaId);
    const dev = await tx.devolucao.create({
      data: { numero, tipo: args.tipo, vendaId: v.id, empresaId: v.empresaId, clienteId: v.clienteId, total: D(total), observacao: t(args.observacao), usuarioNome: u.nome,
        itens: { create: linhas.map((l) => ({ vendaItemId: l.it.id, produtoId: l.it.produtoId, quantidade: new Prisma.Decimal(l.quantidade), valorUnit: D(l.unit), total: D(l.tl) })) } },
    });
    for (const l of linhas) {
      const saida = await tx.movimentoEstoque.findFirst({ where: { origemTipo: "VENDA", origemId: v.id, produtoId: l.it.produtoId }, orderBy: { createdAt: "desc" } });
      const prod = await tx.produto.findUniqueOrThrow({ where: { id: l.it.produtoId }, select: { localPadraoId: true, controlaEstoque: true } });
      if (!prod.controlaEstoque) continue;
      // volta para onde saiu; se saiu de um carro (venda não usa carro), volta para a loja
      const localId = saida && !(await localEhCarro(tx, saida.localId)) ? saida.localId : await localDaLoja(tx, prod.localPadraoId);
      await entrada(tx, { produtoId: l.it.produtoId, localId, quantidade: l.quantidade, custoUnit: Number(l.it.custoUnit), origemTipo: "DEVOLUCAO", origemId: dev.id, observacao: `${args.tipo === "TROCA" ? "Troca" : "Devolução"} nº ${numero} da venda ${v.numero}`, usuarioId: u.id });
    }
    if (args.tipo === "TROCA") {
      await tx.valeCompra.create({ data: { codigo: `VC${String(numero).padStart(5, "0")}`, clienteId: v.clienteId, devolucaoId: dev.id, valor: D(total), saldo: D(total) } });
    } else if (total > 0) {
      await garantirPadroes(tx);
      const cat = await categoria(tx, "Devoluções de vendas", "PAGAR");
      const hoje = diaSP(new Date());
      await tx.lancamento.create({ data: { tipo: "PAGAR", descricao: `Devolução nº ${numero} da venda ${v.numero}`, pessoaId: v.clienteId, categoriaId: cat.id, valor: D(total), vencimento: hoje, competencia: hoje, origemTipo: "DEVOLUCAO", origemId: dev.id, empresaId: v.empresaId } });
    }
    await tx.vendaHistorico.create({ data: { vendaId: v.id, descricao: `${args.tipo === "TROCA" ? "Troca" : "Devolução"} nº ${numero}: ${linhas.map((l) => `${l.quantidade} un.`).join(", ")} voltaram ao estoque`, usuarioNome: u.nome } });
    return dev;
  }, { timeout: 30000 });
}

// ---------- lista

export type ParamsVendas = Record<string, string | undefined>;

/** Filtros da lista: período (pela data), busca simples e busca avançada. */
/** `todasSituacoes`: ignora o "exibir na listagem" das situações (cartões de resumo, que contam as canceladas). */
export async function whereVendas(tipo: "PEDIDO" | "SERVICO" | "BALCAO", sp: ParamsVendas, opts: { todasSituacoes?: boolean } = {}): Promise<Prisma.VendaWhereInput> {
  const w: Prisma.VendaWhereInput[] = [tipo === "BALCAO" ? { tipo } : { tipo: { in: ["PEDIDO", "SERVICO"] } }];
  const buscando = !!(sp.q || sp.codigo || sp.de || sp.ate || sp.cli);
  const per = buscando && !sp.periodo ? null : periodoDia(sp.periodo, sp.pde, sp.pate);
  // a data da venda tem hora: o dia vai da meia-noite às 23:59 de Brasília
  const H = 3 * 3600_000;
  if (per) w.push({ data: { gte: new Date(per.de.getTime() + H), lt: new Date(per.ate.getTime() + 86400_000 + H) } });
  // cada palavra em qualquer ordem: nº da venda, cliente (nome, fantasia, CPF/CNPJ) ou produto/serviço vendido
  const pessoas = await pessoasDaBusca(sp.q);
  w.push(...cadaPalavra(sp.q, (p): Prisma.VendaWhereInput[] => {
    const num = numeroPalavra(p);
    return [...(num ? [{ numero: num }] : []), ...daPessoa<Prisma.VendaWhereInput>(pessoas, p, "clienteId", "cliente"),
      { itens: { some: { produto: { nome: contem(p) } } } }, { itens: { some: { descricao: contem(p) } } }, { servicos: { some: { servico: { nome: contem(p) } } } }];
  }));
  if (sp.codigo) w.push({ numero: Number(sp.codigo) || -1 });
  if (sp.de || sp.ate) w.push({ data: { ...(sp.de ? { gte: new Date(`${sp.de}T00:00:00-03:00`) } : {}), ...(sp.ate ? { lte: new Date(`${sp.ate}T23:59:59.999-03:00`) } : {}) } });
  if (sp.ede || sp.eate) w.push({ prazoEntrega: { ...(sp.ede ? { gte: parseDia(sp.ede) } : {}), ...(sp.eate ? { lte: parseDia(sp.eate) } : {}) } });
  if (sp.cli) w.push({ clienteId: sp.cli });
  if (sp.prod) w.push({ itens: { some: { produtoId: sp.prod } } });
  if (sp.serv) w.push({ servicos: { some: { servicoId: sp.serv } } });
  if (sp.cc) w.push({ centroCusto: sp.cc });
  const motor = sp.origem ? canalPorSlug(sp.origem) : null;
  if (sp.origem === "ml" || sp.origem === "shopee" || sp.origem === "erp" || motor) {
    // vendas geradas por pedidos dos marketplaces (o pedido guarda o id da venda)
    const canal = sp.origem === "ml" ? { canal: "MERCADO_LIVRE" } : sp.origem === "shopee" ? { canal: "SHOPEE" } : motor ? { canal: motor.canal } : {};
    const ids = (await prisma.pedidoMarketplace.findMany({ where: { vendaId: { not: null }, ...canal }, select: { vendaId: true } })).map((p) => p.vendaId!);
    w.push(sp.origem === "erp" ? { id: { notIn: ids } } : { id: { in: ids } });
  }
  if (sp.s) w.push({ situacaoId: sp.s });
  // situação marcada para não aparecer na lista fica escondida; no balcão, a venda cancelada do PDV sempre aparece
  // (senão ela some da lista e do cartão "Canceladas" e só se vê dentro do caixa)
  else if (!opts.todasSituacoes) w.push({ OR: [{ situacaoId: null }, { situacaoCfg: { exibir: true } }, ...(tipo === "BALCAO" ? [{ situacao: "CANCELADA" as const }] : [])] });
  return { AND: w };
}

export function ordemVendas(o?: string): Prisma.VendaOrderByWithRelationInput[] {
  const dir = o?.startsWith("-") ? "desc" : o ? "asc" : "desc";
  const c = o?.replace(/^-/, "");
  // Desempate fixo (nº e, por fim, o id): sem ele o banco devolve as empatadas em qualquer ordem, e uma venda
  // podia repetir ou faltar ao trocar de página (mesmo cliente, mesmo valor, mesma situação…).
  const id: Prisma.VendaOrderByWithRelationInput = { id: "asc" };
  const empate = [{ numero: "desc" as const }, id];
  if (c === "cliente") return [{ cliente: { nome: dir } }, ...empate];
  if (c === "data") return [{ data: dir }, { numero: dir }, id];
  if (c === "valor") return [{ total: dir }, ...empate];
  if (c === "situacao") return [{ situacaoCfg: { nome: dir } }, ...empate];
  if (c === "numero") return [{ numero: dir }, id];
  // padrão: as mais novas primeiro, pela data (vendas da outra empresa renumeradas na migração ficam no lugar certo)
  return [{ data: dir }, { numero: dir }, id];
}
