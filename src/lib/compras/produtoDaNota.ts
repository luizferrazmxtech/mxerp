import { prisma, type Tx } from "@/lib/db";
import { lojaAtualId } from "@/lib/empresa/loja";
import { gerarCodigoProduto, salvarProduto } from "@/lib/itens/produtos";
import { lerNumero, type DadosProduto } from "@/lib/itens/tipos";
import { maiusculas, type TabelaDaNota } from "./tipos";

/** O que o "Cadastrar produto da nota" manda para o servidor (tudo editável no formulário). */
export type ProdutoDaNota = {
  fornecedorId: string; codigoFornecedor: string;
  codigo: string; nome: string; unidade: string; gtin: string;
  converte: boolean; unidadeCompra: string; fatorConversao: string;
  /** custo na unidade da nota; vira custo por unidade do produto pela conversão */
  custoNota: string; precoVenda: string;
  /** valor de venda por tabela (id do tipo de valor); em branco, vale a margem da tabela sobre o custo */
  precos?: Record<string, string>;
  ncm: string; cest: string; origem: string; cfopInterno: string; cfopExterno: string; csosn: string; cstIcms: string;
};

export type ProdutoCriado = { id: string; codigo: string; nome: string; unidade: string; unidadeCompra: string | null; fatorConversao: number };

/**
 * Tabelas de valor que o cadastro pela nota preenche: a padrão e as de valor à vista e parcelado desta empresa,
 * as mesmas linhas com que o cadastro normal do produto já abre.
 */
export async function tabelasDoCadastroPelaNota(): Promise<TabelaDaNota[]> {
  const [tipos, loja] = await Promise.all([prisma.tipoValor.findMany({ orderBy: [{ padrao: "desc" }, { nome: "asc" }] }), lojaAtualId()]);
  const padrao = tipos.find((t) => t.padrao) ?? tipos[0];
  return tipos.filter((t) => t.id === padrao?.id || (t.uso && (!loja || !t.lojas.length || t.lojas.includes(loja))))
    .map((t) => ({ id: t.id, nome: t.nome, lucro: Number(t.lucro), uso: t.uso, padrao: t.id === padrao?.id }));
}

/**
 * Cadastra o produto a partir do item da NF-e do fornecedor: descrição, código de barras, NCM, CEST, origem e
 * a sugestão fiscal (ST ou não), a conversão de unidade (1 CX = 305 MT) e o código do fornecedor, para a
 * próxima nota já se ligar sozinha. O custo fica por unidade do produto; o estoque só entra ao salvar a compra.
 * Nome, código interno e unidades gravam em MAIÚSCULAS; o código do fornecedor fica como veio, porque é por
 * ele que a próxima nota se liga.
 */
export async function criarProdutoDaNota(d: ProdutoDaNota, usuarioId: string): Promise<ProdutoCriado> {
  const fator = d.converte ? lerNumero(d.fatorConversao) ?? 0 : 1;
  if (d.converte && !(fator > 0)) throw new Error("Informe quantas unidades do produto vêm em 1 unidade da nota");
  const custo = (lerNumero(d.custoNota) ?? 0) / (fator || 1);
  const fmt = (v: number, c = 2) => v.toFixed(c).replace(".", ",");
  const [tabelas, empresas] = await Promise.all([tabelasDoCadastroPelaNota(), prisma.empresa.findMany({ select: { id: true } })]);
  // sem preço informado, vale a margem de cada tabela (padrão, à vista, parcelado) sobre o custo
  const valores = tabelas.map((t) => {
    const preco = lerNumero(d.precos?.[t.id] ?? "") || (t.padrao && lerNumero(d.precoVenda)) || Math.round(custo * (1 + t.lucro / 100) * 100) / 100;
    const lucro = custo > 0 && preco > 0 ? Math.round(((preco - custo) / custo) * 10000) / 100 : t.lucro;
    return { tipoValorId: t.id, nome: t.nome, lucroSugerido: String(t.lucro), lucroUtilizado: fmt(lucro), valor: fmt(preco), ativo: true };
  });
  const codigo = maiusculas(d.codigo) || (await gerarCodigoProduto());
  const dados: DadosProduto = {
    nome: maiusculas(d.nome), codigo, gtin: d.gtin, grupoId: "", controlaEstoque: true, emiteNota: true, possuiVariacoes: false, possuiComposicao: false,
    unidade: maiusculas(d.unidade), converte: d.converte, unidadeCompra: maiusculas(d.unidadeCompra), fatorConversao: String(fator).replace(".", ","),
    ativo: true, vendidoSeparadamente: true, vendePdv: true, comissao: "", camposExtras: {}, peso: "", largura: "", altura: "", comprimento: "", descricao: "",
    custo: fmt(custo, 4), despesasAcessorias: "0", outrasDespesas: "0",
    valores,
    estoqueMinimo: "", estoqueMaximo: "", quantidadeInicial: "", localId: "",
    ncm: d.ncm, cest: d.cest, origem: d.origem || "0", codigoBeneficio: "", pesoLiquido: "", pesoBruto: "", numeroFci: "", produtoEspecifico: "Não usar",
    cfopInterno: d.cfopInterno, cfopExterno: d.cfopExterno, csosn: d.csosn, cstIcms: d.cstIcms, aliquotaIcms: "", cstPis: "", cstCofins: "", cClassTrib: "",
    fornecedores: d.fornecedorId ? [{ fornecedorId: d.fornecedorId, nome: "", codigo: d.codigoFornecedor }] : [],
    lojas: empresas.map((e) => e.id), variacoes: [], componentes: [],
  };
  const p = await salvarProduto(dados, usuarioId);
  return { id: p.id, codigo: p.codigo, nome: p.nome, unidade: p.unidade, unidadeCompra: p.unidadeCompra, fatorConversao: Number(p.fatorConversao) };
}

/**
 * Completa o cadastro fiscal de produtos já existentes com o que veio na nota, só nos campos vazios
 * (NCM, CEST e código de barras): não muda nada que alguém já tenha preenchido.
 */
export async function completarFiscal(tx: Tx, produtoId: string, nota: { ncm: string; cest: string; ean: string; origem: string }) {
  const p = await tx.produto.findUnique({ where: { id: produtoId }, select: { ncm: true, cest: true, gtin: true } });
  if (!p) return;
  const dados: { ncm?: string; cest?: string; gtin?: string; origem?: number } = {};
  if (!p.ncm && /^\d{8}$/.test(nota.ncm)) {
    dados.ncm = nota.ncm;
    // origem só junto com o NCM: produto sem NCM nunca teve a parte fiscal conferida
    if (/^[0-8]$/.test(nota.origem)) dados.origem = Number(nota.origem);
  }
  if (!p.cest && /^\d{7}$/.test(nota.cest)) dados.cest = nota.cest;
  if (!p.gtin && nota.ean && !(await tx.produto.findFirst({ where: { gtin: nota.ean }, select: { id: true } }))) dados.gtin = nota.ean;
  if (Object.keys(dados).length) await tx.produto.update({ where: { id: produtoId }, data: dados });
}
