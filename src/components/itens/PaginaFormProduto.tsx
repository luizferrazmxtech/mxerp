import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { whereLocaisDaLoja } from "@/lib/estoque/locais";
import { Pagina } from "@/components/ui/Pagina";
import { destinoSeguro } from "@/lib/empresa/abrirNaEmpresa";
import FormProduto, { type InicialProduto } from "./FormProduto";
import { lojaAtual } from "@/lib/empresa/atual";
import { SEGMENTO_VEICULOS, VEICULO_VAZIO, nomeSugerido } from "@/lib/veiculos/tipos";
import { daLojaAtual } from "@/lib/veiculos/precos";
import { veiculoParaForm } from "@/lib/veiculos/veiculos";
import { trocaDaVistoria } from "@/lib/veiculos/troca";

const cnpjFmt = (c: string) => c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
const n = (v: unknown, casas = 2) => (v == null ? "" : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: 4 }));

export default async function PaginaFormProduto({ id, aba, voltar, veiculo, vistoriaId }: {
  id?: string; aba?: string; voltar?: string;
  /** cadastro novo vindo da tela Veículos: já começa como veículo, só na loja atual, com 1 unidade */
  veiculo?: boolean;
  /** entrada no estoque do usado avaliado: os dados do veículo e o custo vêm da vistoria */
  vistoriaId?: string;
}) {
  if (id) {
    // variação se edita pelo produto principal (código, código de barras, preço e estoque de cada uma ficam lá)
    const v = await prisma.produto.findUnique({ where: { id }, select: { paiId: true } });
    if (v?.paiId) redirect(`/produtos/${v.paiId}/editar`);
  }
  const [grupos, unidades, tipos, locais, depositos, empresas, campos, grades] = await Promise.all([
    prisma.grupoProduto.findMany({ orderBy: { nome: "asc" }, include: { pai: { select: { nome: true } } } }),
    prisma.unidade.findMany({ orderBy: { sigla: "asc" } }),
    prisma.tipoValor.findMany({ orderBy: [{ padrao: "desc" }, { nome: "asc" }] }),
    prisma.local.findMany({ where: { ativo: true, ...(await whereLocaisDaLoja()) }, orderBy: { codigo: "asc" }, include: { deposito: { select: { nome: true } } } }),
    prisma.deposito.findMany({ where: { ativo: true }, orderBy: { nome: "asc" } }),
    prisma.empresa.findMany({ select: { id: true, nomeFantasia: true, razaoSocial: true, cnpj: true } }),
    prisma.campoExtra.findMany({ where: { entidade: "PRODUTO" }, orderBy: [{ ordem: "asc" }, { nome: "asc" }] }),
    prisma.grade.findMany({ orderBy: { nome: "asc" } }),
  ]);
  const loja = await lojaAtual();
  const segVeiculos = loja?.segmento === SEGMENTO_VEICULOS;
  // produto com variações: o estoque é a soma das variações (o saldo fica em cada uma)
  const idsEstoque = id ? [id, ...(await prisma.produto.findMany({ where: { paiId: id }, select: { id: true } })).map((f) => f.id)] : [];
  const saldos = id ? await prisma.saldo.findMany({ where: { produtoId: { in: idsEstoque } }, include: { local: { select: { depositoId: true } } } }) : [];
  const padrao = tipos.find((t) => t.padrao) ?? tipos[0];
  let inicial: InicialProduto = {
    nome: "", codigo: "", gtin: "", grupoId: "", controlaEstoque: true, emiteNota: true, possuiVariacoes: false, possuiComposicao: false,
    unidade: unidades.find((u) => u.padrao)?.sigla ?? "UN", converte: false, unidadeCompra: "", fatorConversao: "1",
    ativo: true, vendidoSeparadamente: true, vendePdv: true, comissao: "", camposExtras: {}, peso: "", largura: "", altura: "", comprimento: "", descricao: "",
    custo: "0,00", despesasAcessorias: "0,00", outrasDespesas: "0,00",
    // produto novo já vem com a linha da tabela padrão e das tabelas à vista e parcelado desta loja
    valores: tipos.filter((t) => t.id === padrao?.id || (t.uso && (!loja || !t.lojas.length || t.lojas.includes(loja.id))))
      .map((t) => ({ tipoValorId: t.id, nome: t.nome, lucroSugerido: String(Number(t.lucro)), lucroUtilizado: n(t.lucro), valor: "0,00", ativo: true })),
    estoqueMinimo: "", estoqueMaximo: "", quantidadeInicial: "", localId: "",
    ncm: "", cest: "", origem: "0", codigoBeneficio: "", pesoLiquido: "", pesoBruto: "", numeroFci: "", produtoEspecifico: "Não usar",
    cfopInterno: "", cfopExterno: "", csosn: "", cstIcms: "", aliquotaIcms: "", cstPis: "", cstCofins: "", cClassTrib: "",
    fornecedores: [], lojas: empresas.map((e) => e.id), gradeIds: [], variacoes: [], componentes: [], fotos: [], reducaoBcIcms: "",
    ...(veiculo && segVeiculos ? {
      // veículo é da loja de veículos (não aparece nas outras empresas) e entra com 1 unidade no estoque padrão
      veiculo: { ...VEICULO_VAZIO, dataEntrada: new Date().toISOString().slice(0, 10) }, lojas: loja ? [loja.id] : empresas.map((e) => e.id),
      unidade: "UN", quantidadeInicial: "1", vendePdv: false, ncm: "87032310",
    } : {}),
  };
  // usado que entrou na troca: dados do veículo e custo (valor avaliado + reparos estimados) vêm da vistoria
  const vistoria = !id && veiculo && segVeiculos && vistoriaId ? await daLojaAtual(await prisma.vistoria.findUnique({ where: { id: vistoriaId } })) : null;
  if (vistoria && vistoria.situacao !== "CANCELADA" && !vistoria.produtoId && inicial.veiculo) {
    const dv = {
      ...inicial.veiculo, tipo: vistoria.tipo, marca: vistoria.marca ?? "", modelo: vistoria.modelo ?? "", versao: vistoria.versao ?? "",
      anoFabricacao: vistoria.anoFabricacao ? String(vistoria.anoFabricacao) : "", anoModelo: vistoria.anoModelo ? String(vistoria.anoModelo) : "", placa: vistoria.placa ?? "", chassi: vistoria.chassi ?? "",
      renavam: vistoria.renavam ?? "", cor: vistoria.cor ?? "", combustivel: vistoria.combustivel ?? inicial.veiculo.combustivel, cambio: vistoria.cambio ?? "", km: vistoria.km != null ? String(vistoria.km) : "",
      codigoFipe: vistoria.codigoFipe ?? "", valorFipe: vistoria.valorFipe ? n(vistoria.valorFipe) : "",
    };
    // já entrou como pagamento de uma venda: o custo é o valor pelo qual a loja ficou com ele (a conta a pagar compensada)
    const troca = await trocaDaVistoria(vistoria);
    inicial = { ...inicial, veiculo: dv, nome: nomeSugerido(dv), custo: n(troca?.valor ?? vistoria.valorAvaliado ?? 0), outrasDespesas: n(vistoria.custoReparos) };
  }
  if (id) {
    const p = await prisma.produto.findUnique({
      where: { id },
      include: { veiculo: true, valores: { include: { tipoValor: true } }, fornecedores: { include: { fornecedor: { select: { nome: true } } } }, variacoes: { orderBy: { ordem: "asc" } }, componentes: { include: { componente: { select: { nome: true } } } },
        filhos: { orderBy: { codigo: "asc" }, select: { id: true, codigo: true, gtin: true, ativo: true, atributos: true, variacaoNome: true, precoProprio: true, precoVenda: true } } },
    });
    if (!p) notFound();
    const estFilhos = new Map((await prisma.saldo.groupBy({ by: ["produtoId"], where: { produtoId: { in: p.filhos.map((f) => f.id) } }, _sum: { quantidade: true } })).map((x) => [x.produtoId, Number(x._sum.quantidade ?? 0)]));
    const fotos = await prisma.anexo.findMany({ where: { entidade: "FOTO_PRODUTO", entidadeId: id }, orderBy: [{ ordem: "asc" }, { createdAt: "asc" }], select: { id: true } });
    const s = (x: string | null) => x ?? "";
    inicial = {
      id, nome: p.nome, codigo: p.codigo, gtin: s(p.gtin), grupoId: s(p.grupoId), controlaEstoque: p.controlaEstoque, emiteNota: p.emiteNota,
      possuiVariacoes: p.possuiVariacoes, possuiComposicao: p.possuiComposicao, unidade: p.unidade, converte: !!p.unidadeCompra,
      unidadeCompra: s(p.unidadeCompra), fatorConversao: n(p.fatorConversao, 0), ativo: p.ativo, vendidoSeparadamente: p.vendidoSeparadamente, vendePdv: p.vendePdv,
      comissao: n(p.comissao), camposExtras: (p.camposExtras ?? {}) as Record<string, string>,
      peso: n(p.peso, 0), largura: n(p.largura, 0), altura: n(p.altura, 0), comprimento: n(p.comprimento, 0), descricao: s(p.descricao),
      custo: n(p.custo), despesasAcessorias: n(p.despesasAcessorias), outrasDespesas: n(p.outrasDespesas),
      valores: p.valores.length
        ? p.valores.map((v) => ({ tipoValorId: v.tipoValorId, nome: v.tipoValor.nome, lucroSugerido: String(Number(v.tipoValor.lucro)), lucroUtilizado: n(v.lucroUtilizado), valor: n(v.valor), ativo: v.ativo }))
        // produto criado por outra tela (OS, nota de entrada…) sem a tabela de valores: parte do preço atual
        : padrao ? [{ tipoValorId: padrao.id, nome: padrao.nome, lucroSugerido: String(Number(padrao.lucro)), lucroUtilizado: n(Number(p.custo) > 0 ? ((Number(p.precoVenda) - Number(p.custo)) / Number(p.custo)) * 100 : 0), valor: n(p.precoVenda), ativo: true }] : [],
      estoqueMinimo: Number(p.estoqueMinimo) ? n(p.estoqueMinimo, 0) : "", estoqueMaximo: n(p.estoqueMaximo, 0), quantidadeInicial: "", localId: s(p.localPadraoId),
      ncm: s(p.ncm), cest: s(p.cest), origem: String(p.origem), codigoBeneficio: s(p.codigoBeneficio), pesoLiquido: n(p.pesoLiquido, 0), pesoBruto: n(p.pesoBruto, 0),
      numeroFci: s(p.numeroFci), produtoEspecifico: p.produtoEspecifico ?? "Não usar",
      cfopInterno: s(p.cfopInterno), cfopExterno: s(p.cfopExterno), csosn: s(p.csosn), cstIcms: s(p.cstIcms), aliquotaIcms: n(p.aliquotaIcms),
      cstPis: s(p.cstPis), cstCofins: s(p.cstCofins), cClassTrib: s(p.cClassTrib), reducaoBcIcms: n(p.reducaoBcIcms),
      veiculo: p.veiculo ? veiculoParaForm(p.veiculo) : segVeiculos ? null : undefined,
      fornecedores: p.fornecedores.map((f) => ({ fornecedorId: f.fornecedorId, nome: f.fornecedor.nome, codigo: s(f.codigo) })),
      lojas: p.lojas.length ? p.lojas : empresas.map((e) => e.id),
      gradeIds: p.gradeIds,
      variacoes: p.filhos.length
        ? p.filhos.map((f) => ({ id: f.id, atributos: (f.atributos ?? {}) as Record<string, string>, nome: s(f.variacaoNome), codigo: f.codigo, gtin: s(f.gtin),
            preco: f.precoProprio ? n(f.precoVenda) : "", quantidadeInicial: "", ativo: f.ativo, estoque: estFilhos.get(f.id) ?? 0 }))
        // variações do cadastro antigo (só nome): viram variações com estoque ao salvar
        : p.variacoes.map((v) => ({ atributos: {}, nome: v.nome, codigo: s(v.codigo), gtin: s(v.gtin), preco: "", quantidadeInicial: "", ativo: true })),
      componentes: p.componentes.map((c) => ({ componenteId: c.componenteId, nome: c.componente.nome, quantidade: n(c.quantidade, 0) })),
      fotos: fotos.map((f) => f.id),
    };
  }
  if (id) {
    // tabela à vista ou parcelado criada depois do produto: a linha aparece (sem valor) para dar o preço aqui mesmo
    const faltam = tipos.filter((t) => t.uso && (!loja || !t.lojas.length || t.lojas.includes(loja.id)) && !inicial.valores.some((v) => v.tipoValorId === t.id));
    inicial = { ...inicial, valores: [...inicial.valores, ...faltam.map((t) => ({ tipoValorId: t.id, nome: t.nome, lucroSugerido: String(Number(t.lucro)), lucroUtilizado: "0,00", valor: "0,00", ativo: true }))] };
  }
  const acao = id ? "Editar" : "Adicionar";
  const ehVeiculo = !!inicial.veiculo;
  return (
    <Pagina titulo={`${acao} ${ehVeiculo ? "veículo" : "produto"}`} trilha={[ehVeiculo ? { rotulo: "Veículos", href: "/veiculos" } : { rotulo: "Produtos", href: "/produtos" }, { rotulo: acao }]}>
      <FormProduto inicial={inicial} op={{
        grupos: grupos.map((g) => ({ id: g.id, nome: g.pai ? `${g.pai.nome} › ${g.nome}` : g.nome })),
        unidades: unidades.map((u) => ({ sigla: u.sigla, nome: u.nome })),
        // só as tabelas que valem nesta empresa (as que o produto já tem aparecem de qualquer forma)
        tiposValor: tipos.filter((t) => !loja || !t.lojas.length || t.lojas.includes(loja.id)).map((t) => ({ id: t.id, nome: t.nome, lucro: Number(t.lucro), uso: t.uso })),
        locais: locais.map((l) => ({ id: l.id, codigo: l.codigo, deposito: l.deposito.nome })),
        depositos: depositos.map((dp) => ({ id: dp.id, nome: dp.nome, quantidade: saldos.filter((s) => s.local.depositoId === dp.id).reduce((a, s) => a + Number(s.quantidade), 0) })),
        lojas: empresas.map((e) => ({ id: e.id, nome: e.nomeFantasia || e.razaoSocial, cnpj: cnpjFmt(e.cnpj) })),
        campos: campos.map((c) => ({ id: c.id, nome: c.nome })),
        grades: grades.map((g) => ({ id: g.id, nome: g.nome, variacoes: g.variacoes })),
        veiculos: segVeiculos,
      }} abaInicial={aba ?? (ehVeiculo && !id ? "veiculo" : undefined)} voltar={voltar ? destinoSeguro(voltar) : undefined}
        vistoria={vistoria && vistoria.situacao !== "CANCELADA" && !vistoria.produtoId ? vistoria.id : undefined} />
    </Pagina>
  );
}
