import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { lerNumero } from "@/lib/itens/tipos";
import { estoquesDe } from "@/lib/itens/produtos";
import { lojaAtualId } from "@/lib/empresa/loja";
import { proximoDocLivre } from "@/lib/sequencia";
import {
  NEGOCIACAO_EDITAVEL, TIPOS_PAGAMENTO, calcularFinanciamento, chaveCoef, lerCoeficientes, lerRetornos, nomePagamento,
  type DadosNegociacao,
} from "./negocio";
import { normalizarPlaca } from "./tipos";
import { daLojaAtual, doisPrecos, lojaDeVeiculos, precosDosProdutos, tabelasDeUso } from "./precos";
import { tituloVistoria } from "./vistorias";

const t = (s: string | undefined | null) => (s ?? "").trim() || null;
const D = (n: number) => new Prisma.Decimal(Math.round((n + Number.EPSILON) * 100) / 100);
const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
type Usuario = { id: string; nome: string };

/** Veículo da proposta: tem que ser um veículo desta loja. */
async function veiculoDaLoja(produtoId: string) {
  const p = await prisma.produto.findUnique({ where: { id: produtoId }, select: { id: true, nome: true, codigo: true, precoVenda: true, custo: true, lojas: true, ativo: true, veiculo: { select: { id: true } } } });
  const loja = await lojaAtualId();
  if (!p || !p.veiculo || (loja && p.lojas.length && !p.lojas.includes(loja))) throw new Error("Escolha um veículo desta loja");
  return p;
}

/**
 * Grava a proposta. `enviar` manda para a análise do gerente (exige cliente e pagamentos fechando com o valor
 * proposto); sem enviar fica como rascunho do vendedor.
 */
export async function salvarNegociacao(d: DadosNegociacao, u: Usuario, enviar: boolean, id?: string) {
  await lojaDeVeiculos();
  const atual = id ? await daLojaAtual(await prisma.negociacao.findUnique({ where: { id }, select: { empresaId: true, situacao: true, produtoId: true } })) : null;
  if (id && !atual) throw new Error("Proposta não encontrada nesta empresa");
  if (atual && !NEGOCIACAO_EDITAVEL.has(atual.situacao)) throw new Error("Esta proposta já foi decidida e não pode mais ser alterada. Cadastre uma nova proposta.");

  const produto = await veiculoDaLoja(d.produtoId);
  if (!id || atual?.produtoId !== produto.id) {
    const e = (await estoquesDe([produto.id])).get(produto.id);
    if (!e || e.fisico <= 0) throw new Error(`${produto.nome} não está no estoque (já vendido ou sem entrada): não dá para abrir proposta.`);
  }
  const tabelas = await tabelasDeUso();
  const precos = doisPrecos(Number(produto.precoVenda), (await precosDosProdutos([produto.id], tabelas)).get(produto.id), tabelas);
  const tabela = d.tabela === "PARCELADO" && precos.parcelado != null ? "PARCELADO" : "AVISTA";
  const valorTabela = tabela === "PARCELADO" ? precos.parcelado! : precos.avista;
  const valorProposta = lerNumero(d.valorProposta) ?? 0;
  if (valorProposta <= 0) throw new Error("Informe o valor da proposta pelo veículo");

  const clienteId = t(d.clienteId);
  if (enviar && !clienteId && !t(d.interessado)) throw new Error("Informe o cliente (ou o nome do interessado) para enviar a proposta à análise");
  const vendedor = t(d.vendedorId) ? await prisma.usuario.findUnique({ where: { id: d.vendedorId }, select: { id: true, nome: true } }) : null;

  const tipos = new Set<string>(TIPOS_PAGAMENTO.map((x) => x.valor));
  const vistoriasUsadas = new Set<string>();
  const pagamentos: Prisma.NegociacaoPagamentoUncheckedCreateWithoutNegociacaoInput[] = [];
  for (const [ordem, p] of d.pagamentos.entries()) {
    if (!tipos.has(p.tipo)) throw new Error("Forma de pagamento inválida");
    const nome = nomePagamento(p.tipo);
    const valor = lerNumero(p.valor) ?? 0;
    if (valor <= 0) throw new Error(`${nome}: informe o valor`);
    const base = { ordem, tipo: p.tipo, valor: D(valor), observacao: t(p.observacao) };
    if (p.tipo === "TROCA") {
      const v = t(p.vistoriaId) ? await daLojaAtual(await prisma.vistoria.findUnique({ where: { id: p.vistoriaId }, select: { id: true, empresaId: true, numero: true, situacao: true, valorAvaliado: true } })) : null;
      if (!v) throw new Error("Usado na troca: escolha a vistoria do veículo (cadastre em Veículos › Vistorias)");
      if (v.situacao === "CANCELADA") throw new Error(`A vistoria ${v.numero} está cancelada`);
      if (vistoriasUsadas.has(v.id)) throw new Error(`A vistoria ${v.numero} está duas vezes na proposta`);
      if (enviar && v.situacao !== "CONCLUIDA") throw new Error(`Conclua a vistoria ${v.numero} (com o valor avaliado) antes de enviar a proposta à análise`);
      vistoriasUsadas.add(v.id);
      pagamentos.push({ ...base, vistoriaId: v.id });
    } else if (p.tipo === "FINANCIAMENTO") {
      const f = t(p.financeiraId) ? await daLojaAtual(await prisma.financeira.findUnique({ where: { id: p.financeiraId } })) : null;
      if (!f) throw new Error("Financiamento: escolha a financeira (cadastre em Veículos › Financeiras)");
      const retorno = lerRetornos(f.retornos).find((r) => r.codigo === t(p.retorno)?.toUpperCase());
      if (!retorno) throw new Error(`Financiamento ${f.nome}: escolha o retorno`);
      const prazo = Number(p.prazo) || 0;
      if (!f.prazos.includes(prazo)) throw new Error(`Financiamento ${f.nome}: escolha o prazo`);
      // o coeficiente vale o da tabela da financeira; sem ele na tabela, o digitado na proposta
      const coeficiente = lerCoeficientes(f.coeficientes)[chaveCoef(retorno.codigo, prazo)] ?? lerNumero(p.coeficiente ?? "") ?? null;
      if (coeficiente != null && (coeficiente <= 0 || coeficiente >= 2)) throw new Error(`Financiamento ${f.nome}: coeficiente inválido`);
      const c = calcularFinanciamento(valor, coeficiente, retorno.percentual, prazo);
      pagamentos.push({ ...base, financeiraId: f.id, retorno: retorno.codigo, retornoPerc: new Prisma.Decimal(retorno.percentual), prazo, coeficiente: coeficiente == null ? null : new Prisma.Decimal(coeficiente), parcela: c.parcela == null ? null : D(c.parcela), valorRetorno: D(c.valorRetorno) });
    } else if (p.tipo === "CARTAO_CREDITO") {
      const vezes = Math.max(1, Math.min(36, Number(p.vezes) || 1));
      pagamentos.push({ ...base, vezes });
    } else pagamentos.push(base);
  }
  if (enviar) {
    if (!pagamentos.length) throw new Error("Informe como o cliente vai pagar antes de enviar à análise");
    const soma = pagamentos.reduce((s, p) => s + Number(p.valor), 0);
    if (Math.abs(soma - valorProposta) > 0.009) throw new Error(`Os pagamentos somam ${brl(soma)} e a proposta é de ${brl(valorProposta)}: ${soma < valorProposta ? "faltam" : "sobram"} ${brl(Math.abs(soma - valorProposta))}.`);
  }
  const validade = t(d.validade) ? new Date(`${d.validade}T00:00:00Z`) : null;
  const dados = {
    produtoId: produto.id, clienteId, interessado: t(d.interessado), telefone: t(d.telefone), vendedorId: vendedor?.id ?? u.id, vendedorNome: vendedor?.nome ?? u.nome,
    tabela, valorTabela: D(valorTabela), valorProposta: D(valorProposta), validade: validade && !isNaN(validade.getTime()) ? validade : null, observacoes: t(d.observacoes),
    situacao: enviar ? "ANALISE" : atual?.situacao === "CONTRAPROPOSTA" ? "CONTRAPROPOSTA" : "RASCUNHO",
  };
  return prisma.$transaction(async (tx) => {
    if (id) {
      await tx.negociacaoPagamento.deleteMany({ where: { negociacaoId: id } });
      return tx.negociacao.update({ where: { id }, data: { ...dados, pagamentos: { create: pagamentos } } });
    }
    const numero = await proximoDocLivre(tx, tx.negociacao, "NEGOCIACAO");
    return tx.negociacao.create({ data: { ...dados, numero, pagamentos: { create: pagamentos } } });
  });
}

export type Decisao = "APROVAR" | "RECUSAR" | "CONTRAPROPOSTA";

/** Análise do gerente: aprova, recusa ou devolve com contraproposta (valor mínimo pelo veículo). */
export async function analisarNegociacao(id: string, decisao: Decisao, parecer: string, valorContraproposta: string, u: Usuario) {
  const n = await daLojaAtual(await prisma.negociacao.findUnique({ where: { id }, select: { empresaId: true, situacao: true, numero: true, valorProposta: true, pagamentos: { select: { valor: true } } } }));
  if (!n) throw new Error("Proposta não encontrada nesta empresa");
  if (!["ANALISE", "CONTRAPROPOSTA"].includes(n.situacao)) throw new Error(`A proposta nº ${n.numero} não está em análise`);
  const contra = lerNumero(valorContraproposta) ?? 0;
  if (decisao === "CONTRAPROPOSTA" && contra <= 0) throw new Error("Informe o valor da contraproposta");
  if (decisao === "RECUSAR" && !parecer.trim()) throw new Error("Explique o motivo da recusa para o vendedor");
  if (decisao === "APROVAR") {
    const soma = n.pagamentos.reduce((s, p) => s + Number(p.valor), 0);
    if (Math.abs(soma - Number(n.valorProposta)) > 0.009) throw new Error("Os pagamentos não fecham com o valor da proposta: peça ao vendedor para corrigir e enviar de novo");
  }
  return prisma.negociacao.update({
    where: { id },
    data: {
      situacao: decisao === "APROVAR" ? "APROVADA" : decisao === "RECUSAR" ? "RECUSADA" : "CONTRAPROPOSTA",
      parecer: parecer.trim() || null, valorContraproposta: decisao === "CONTRAPROPOSTA" ? D(contra) : null,
      analisadoPorId: u.id, analisadoPorNome: u.nome, analisadoEm: new Date(),
    },
  });
}

export async function cancelarNegociacao(id: string) {
  const n = await daLojaAtual(await prisma.negociacao.findUnique({ where: { id }, select: { empresaId: true, situacao: true, numero: true } }));
  if (!n) throw new Error("Proposta não encontrada nesta empresa");
  if (n.situacao === "VENDIDA") throw new Error(`A proposta nº ${n.numero} já virou venda`);
  await prisma.negociacao.update({ where: { id }, data: { situacao: "CANCELADA" } });
}

/**
 * Propostas aprovadas que já viraram venda: quando existe venda (não cancelada) do veículo para o cliente depois da
 * proposta, ela passa para "Vendida" e guarda a venda. Chamado ao abrir a lista e a proposta.
 */
export async function marcarVendidas() {
  const aprovadas = await prisma.negociacao.findMany({ where: { situacao: "APROVADA" }, select: { id: true, produtoId: true, clienteId: true, createdAt: true } });
  for (const n of aprovadas) {
    const venda = await prisma.venda.findFirst({
      where: { situacao: { in: ["ABERTA", "CONCLUIDA"] }, createdAt: { gte: n.createdAt }, itens: { some: { produtoId: n.produtoId } }, ...(n.clienteId ? { clienteId: n.clienteId } : {}) },
      orderBy: { createdAt: "asc" }, select: { id: true },
    });
    if (venda) await prisma.negociacao.update({ where: { id: n.id }, data: { situacao: "VENDIDA", vendaRef: venda.id } });
  }
}

export type LinhaNegociacao = {
  id: string; numero: number; data: Date; situacao: string; produtoId: string; veiculo: string; placa: string | null; foto: string | null;
  cliente: string; vendedor: string | null; tabela: string; valorTabela: number; valorProposta: number; diferenca: number; pagamentos: string[];
  troca: number; financiado: number; retorno: number; valorContraproposta: number | null; validade: Date | null;
};

/** Propostas da loja atual, com o resumo por situação. Padrão: as que ainda pedem ação (rascunho, análise, contraproposta, aprovada). */
export async function listarNegociacoes(sp: Record<string, string | undefined>) {
  await marcarVendidas();
  const and: Prisma.NegociacaoWhereInput[] = [];
  const q = sp.q?.trim();
  if (q) {
    const c = { contains: q, mode: "insensitive" as const };
    const placa = normalizarPlaca(q);
    and.push({ OR: [
      { interessado: c }, { vendedorNome: c }, { cliente: { is: { nome: c } } }, { produto: { is: { nome: c } } },
      ...(placa.length >= 3 ? [{ produto: { is: { veiculo: { is: { placa: { contains: placa } } } } } }] : []),
      ...(/^\d+$/.test(q) ? [{ AND: [{ numero: Number(q) }] }] : []),
    ] });
  }
  if (sp.veiculo) and.push({ produtoId: sp.veiculo });
  if (sp.vendedor) and.push({ vendedorId: sp.vendedor });
  const todas = await prisma.negociacao.findMany({
    where: { AND: and }, orderBy: [{ data: "desc" }, { numero: "desc" }],
    include: { cliente: { select: { nome: true } }, produto: { select: { nome: true, veiculo: { select: { marca: true, modelo: true, versao: true, anoModelo: true, placa: true } } } }, pagamentos: { orderBy: { ordem: "asc" }, select: { tipo: true, valor: true, valorRetorno: true } } },
  });
  const ids = [...new Set(todas.map((n) => n.produtoId))];
  const fotos = ids.length ? await prisma.anexo.findMany({ where: { entidade: "FOTO_PRODUTO", entidadeId: { in: ids } }, orderBy: [{ ordem: "asc" }, { createdAt: "asc" }], select: { id: true, entidadeId: true } }) : [];
  const foto = new Map<string, string>();
  for (const f of fotos) if (!foto.has(f.entidadeId)) foto.set(f.entidadeId, f.id);
  const linhas: LinhaNegociacao[] = todas.map((n) => {
    const soma = (tipo: string) => n.pagamentos.filter((p) => p.tipo === tipo).reduce((s, p) => s + Number(p.valor), 0);
    return {
      id: n.id, numero: n.numero, data: n.data, situacao: n.situacao, produtoId: n.produtoId, veiculo: n.produto.veiculo ? tituloVistoria(n.produto.veiculo) : n.produto.nome, placa: n.produto.veiculo?.placa ?? null,
      foto: foto.get(n.produtoId) ?? null, cliente: n.cliente?.nome ?? n.interessado ?? "", vendedor: n.vendedorNome, tabela: n.tabela, valorTabela: Number(n.valorTabela), valorProposta: Number(n.valorProposta),
      diferenca: Number(n.valorProposta) - Number(n.valorTabela), pagamentos: [...new Set(n.pagamentos.map((p) => p.tipo))], troca: soma("TROCA"), financiado: soma("FINANCIAMENTO"),
      retorno: n.pagamentos.reduce((s, p) => s + Number(p.valorRetorno ?? 0), 0), valorContraproposta: n.valorContraproposta == null ? null : Number(n.valorContraproposta), validade: n.validade,
    };
  });
  const de = (s: string) => linhas.filter((l) => l.situacao === s);
  const resumo = { rascunho: de("RASCUNHO"), analise: de("ANALISE"), contraproposta: de("CONTRAPROPOSTA"), aprovada: de("APROVADA"), recusada: de("RECUSADA"), vendida: de("VENDIDA"), cancelada: de("CANCELADA") };
  const sit = sp.sit ?? "abertas";
  const filtradas = sit === "todas" ? linhas : sit === "abertas" ? linhas.filter((l) => ["RASCUNHO", "ANALISE", "CONTRAPROPOSTA", "APROVADA"].includes(l.situacao)) : linhas.filter((l) => l.situacao === sit.toUpperCase());
  return { linhas: filtradas, resumo, total: linhas.length };
}

/** Quantas propostas em aberto cada veículo tem (para os cards e a lista de veículos). */
export async function propostasPorVeiculo(produtoIds: string[]) {
  const mapa = new Map<string, number>();
  if (!produtoIds.length) return mapa;
  const g = await prisma.negociacao.groupBy({ by: ["produtoId"], where: { produtoId: { in: produtoIds }, situacao: { in: ["ANALISE", "CONTRAPROPOSTA", "APROVADA"] } }, _count: true });
  for (const x of g) mapa.set(x.produtoId, x._count);
  return mapa;
}

/** Proposta completa para a tela de análise. */
export async function negociacaoCompleta(id: string) {
  return daLojaAtual(await prisma.negociacao.findUnique({
    where: { id },
    include: {
      cliente: { select: { id: true, nome: true, documento: true, celular: true, telefone: true } },
      produto: { select: { id: true, nome: true, codigo: true, custo: true, despesasAcessorias: true, outrasDespesas: true, precoVenda: true, createdAt: true, veiculo: true } },
      pagamentos: { orderBy: { ordem: "asc" }, include: { financeira: { select: { nome: true } }, vistoria: true } },
    },
  }));
}
