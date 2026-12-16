import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pfxDeTeste } from "./helpers/certificado-teste";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const prod = await import("@/lib/itens/produtos");
const { montarNfe } = await import("@/lib/fiscal/nfe");
const { assinarXml } = await import("@/lib/fiscal/assinatura");
const { lerCertificado } = await import("@/lib/fiscal/certificado");
const { listarVeiculos } = await import("@/lib/veiculos/lista");
const { whereProdutos } = await import("@/lib/itens/filtros");
const { naLoja } = await import("@/lib/empresa/loja");
const { veicProdDe, infAdProdVeiculo } = await import("@/lib/veiculos/veiculos");
const { VEICULO_VAZIO, renavamValido, placaValida, chassiValido, nomeSugerido, placaFmt } = await import("@/lib/veiculos/tipos");
const { menuDoPapel } = await import("@/components/shell/menu");
type DadosProduto = import("@/lib/itens/tipos").DadosProduto;
type DadosNota = import("@/lib/fiscal/nfe").DadosNota;

const { pfx, senha } = pfxDeTeste();
const cert = lerCertificado(pfx, senha);
function validarXsd(xml: string) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "veic-")), "nota.xml");
  fs.writeFileSync(f, xml);
  try { execFileSync("xmllint", ["--noout", "--schema", path.resolve("fiscal-schemas/nfe/nfe_v4.00.xsd"), f], { stdio: "pipe" }); return "ok"; }
  catch (e) { return String((e as { stderr?: Buffer }).stderr ?? e); }
}

beforeAll(() => execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" }));

let localId = "", varejo = "";
beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "Veiculo","HistoricoValor","ProdutoValor","ItemFornecedor","Anexo","Reserva","MovimentoEstoque","Saldo","Produto","TipoValor","Local","Deposito","Sequencia" CASCADE`);
  const dep = await prisma.deposito.create({ data: { nome: "Pátio" } });
  localId = (await prisma.local.create({ data: { depositoId: dep.id, codigo: "P1" } })).id;
  varejo = (await prisma.tipoValor.create({ data: { nome: "Varejo", lucro: 10, padrao: true } })).id;
});

const veiculo = { ...VEICULO_VAZIO, marca: "Volkswagen", modelo: "Gol", versao: "1.0 MPI", anoFabricacao: "2020", anoModelo: "2021", placa: "abc-1d23",
  chassi: "9BWAA05U0LT123456", renavam: "00639884962", cor: "Prata", corDenatran: "10", km: "45.000", cambio: "MANUAL", opcionais: ["Ar-condicionado"] };

const dados = (m: Partial<DadosProduto> = {}): DadosProduto => ({
  nome: "Volkswagen Gol 1.0 MPI 2020/2021 Prata - ABC1D23", codigo: "V1", gtin: "", grupoId: "", controlaEstoque: true, emiteNota: true, possuiVariacoes: false, possuiComposicao: false,
  unidade: "UN", converte: false, unidadeCompra: "", fatorConversao: "1", ativo: true, vendidoSeparadamente: true, vendePdv: false, comissao: "",
  camposExtras: {}, peso: "", largura: "", altura: "", comprimento: "", descricao: "", custo: "40.000,00", despesasAcessorias: "0", outrasDespesas: "0",
  valores: [{ tipoValorId: varejo, nome: "Varejo", lucroSugerido: "10", lucroUtilizado: "10", valor: "52.900,00", ativo: true }],
  estoqueMinimo: "", estoqueMaximo: "", quantidadeInicial: "1", localId, ncm: "87032310", cest: "", origem: "0", codigoBeneficio: "",
  pesoLiquido: "", pesoBruto: "", numeroFci: "", produtoEspecifico: "Não usar", cfopInterno: "", cfopExterno: "", csosn: "", cstIcms: "", aliquotaIcms: "",
  cstPis: "", cstCofins: "", cClassTrib: "", fornecedores: [], lojas: ["loja1"], variacoes: [], componentes: [], veiculo, ...m,
});

describe("validações do veículo", () => {
  it("placa antiga e Mercosul, chassi (VIN) e RENAVAM com dígito", () => {
    expect(placaValida("ABC-1234")).toBe(true);
    expect(placaValida("abc1d23")).toBe(true);
    expect(placaValida("AB12345")).toBe(false);
    expect(placaFmt("abc1234")).toBe("ABC-1234");
    expect(chassiValido("9BWAA05U0LT123456")).toBe(true);
    expect(chassiValido("9BWAA05U0LT12345O")).toBe(false); // letra O não existe no VIN
    expect(renavamValido("00639884962")).toBe(true);
    expect(renavamValido("639884962")).toBe(true); // RENAVAM antigo de 9 dígitos
    expect(renavamValido("00639884963")).toBe(false);
    expect(nomeSugerido(veiculo)).toBe("Volkswagen Gol 1.0 MPI 2020/2021 Prata - ABC1D23");
  });
});

describe("cadastro do veículo como produto unitário", () => {
  it("grava o veículo, entra 1 no estoque e aparece na lista como disponível", async () => {
    const p = await prod.salvarProduto(dados(), null);
    const v = await prisma.veiculo.findUniqueOrThrow({ where: { produtoId: p.id } });
    expect(v).toMatchObject({ placa: "ABC1D23", chassi: "9BWAA05U0LT123456", km: 45000, anoModelo: 2021, opcionais: ["Ar-condicionado"] });
    const saldo = await prisma.saldo.findFirstOrThrow({ where: { produtoId: p.id } });
    expect(Number(saldo.quantidade)).toBe(1);
    const { linhas, resumo } = await listarVeiculos({ q: "abc1d" });
    expect(linhas.map((l) => [l.codigo, l.situacao, l.preco])).toEqual([["V1", "estoque", 52900]]);
    expect(resumo.estoque).toHaveLength(1);
  });

  it("recusa placa repetida, quantidade maior que 1 e RENAVAM inválido", async () => {
    await prod.salvarProduto(dados(), null);
    await expect(prod.salvarProduto(dados({ codigo: "V2", veiculo: { ...veiculo, chassi: "9BWAA05U0LT654321", renavam: "" } }), null)).rejects.toThrow(/placa ABC1D23 já está no veículo V1/);
    await expect(prod.salvarProduto(dados({ codigo: "V3", quantidadeInicial: "2", veiculo: { ...veiculo, placa: "", chassi: "", renavam: "" } }), null)).rejects.toThrow(/unitário/);
    await expect(prod.salvarProduto(dados({ codigo: "V4", veiculo: { ...veiculo, placa: "", chassi: "", renavam: "12345678901" } }), null)).rejects.toThrow(/RENAVAM/);
  });

  it("editar sem mandar o veículo não apaga; mandar null tira a marca de veículo", async () => {
    const p = await prod.salvarProduto(dados(), null);
    await prod.salvarProduto(dados({ veiculo: undefined, nome: "Gol" }), null, p.id);
    expect(await prisma.veiculo.count()).toBe(1);
    await prod.salvarProduto(dados({ veiculo: null }), null, p.id);
    expect(await prisma.veiculo.count()).toBe(0);
  });
});

const nota = (itens: DadosNota["itens"], crt: 1 | 3 = 1): DadosNota => ({
  modelo: 55, serie: 1, numero: 10, cNF: 12345678, emissao: new Date("2027-01-04T13:00:00Z"), tpAmb: 2, naturezaOperacao: "Venda de mercadoria", consumidorFinal: true, presenca: 1,
  emitente: { cnpj: "12345678000195", razaoSocial: "FLY TESTE LTDA", ie: "111111111111", crt,
    endereco: { logradouro: "Rua Teste", numero: "100", bairro: "Centro", codigoMunicipio: "3548906", municipio: "São Carlos", uf: "SP", cep: "13560000" } },
  destinatario: { documento: "11144477735", nome: "Cliente", indIEDest: 9,
    endereco: { logradouro: "Rua B", numero: "2", bairro: "Centro", codigoMunicipio: "3548906", municipio: "São Carlos", uf: "SP", cep: "13560000" } },
  itens, pagamentos: [{ tPag: "01", valor: itens.reduce((s, i) => s + i.quantidade * i.valorUnit, 0) }],
});

describe("NF-e de veículo", () => {
  const item = { codigo: "V1", descricao: "VW Gol 2020/2021", ncm: "87032310", cfop: "5102", unidade: "UN", quantidade: 1, valorUnit: 52900, origem: 0, csosn: "102" };

  it("usado: dados do veículo nas informações do item, válido no schema", async () => {
    const p = await prod.salvarProduto(dados(), null);
    const v = await prisma.veiculo.findUniqueOrThrow({ where: { produtoId: p.id } });
    const inf = infAdProdVeiculo(v);
    expect(inf).toContain("Placa: ABC1D23");
    expect(inf).toContain("Chassi: 9BWAA05U0LT123456");
    expect(inf).toContain("RENAVAM: 00639884962");
    const { xml } = montarNfe(nota([{ ...item, infAdProd: inf }]));
    expect(xml).toContain("<infAdProd>Marca/modelo: Volkswagen Gol 1.0 MPI");
    expect(validarXsd(assinarXml(xml, cert, { tag: "infNFe", pai: "NFe" }))).toBe("ok");
  });

  it("0 km: grupo veicProd completo e válido no schema; faltando dado, avisa antes de emitir", async () => {
    const p = await prod.salvarProduto(dados({ pesoLiquido: "1000", pesoBruto: "1400", veiculo: { ...veiculo, condicao: "NOVO", placa: "", renavam: "", km: "0",
      combustivel: "16", potencia: "84", cilindradas: "999", numeroMotor: "CSE123456", tpPint: "M", tpVeic: "06", espVeic: "1", cMod: "123456", codigoCor: "10", distEixos: "2467", lotacao: "5", tpOp: "1" } }), null);
    const v = await prisma.veiculo.findUniqueOrThrow({ where: { produtoId: p.id } });
    const vp = veicProdDe(v, { codigo: "V1", pesoLiquido: 1000, pesoBruto: 1400 });
    const { xml } = montarNfe(nota([{ ...item, veicProd: vp }]));
    expect(xml).toContain("<indTot>1</indTot><veicProd><tpOp>1</tpOp><chassi>9BWAA05U0LT123456</chassi>");
    expect(validarXsd(assinarXml(xml, cert, { tag: "infNFe", pai: "NFe" }))).toBe("ok");
    expect(() => montarNfe({ ...nota([{ ...item, veicProd: vp }]), modelo: 65 })).toThrow(/NFC-e/);
    expect(() => veicProdDe({ ...v, cMod: null, numeroMotor: null }, { codigo: "V1" })).toThrow(/número do motor, .*código marca\/modelo/);
  });

  it("regime normal: CST 20 com redução de 95% da base (usado em SP)", () => {
    const { xml, totais } = montarNfe(nota([{ ...item, csosn: null, cstIcms: "20", aliquotaIcms: 18, reducaoBcIcms: 95, cstPis: "01", cstCofins: "01" }], 3));
    expect(xml).toContain("<CST>20</CST><modBC>3</modBC><pRedBC>95.0000</pRedBC><vBC>2645.00</vBC><pICMS>18.0000</pICMS><vICMS>476.10</vICMS>");
    expect(xml).toContain("<ICMSTot><vBC>2645.00</vBC><vICMS>476.10</vICMS>");
    expect(totais.vNF).toBe(52900);
    expect(validarXsd(assinarXml(xml, cert, { tag: "infNFe", pai: "NFe" }))).toBe("ok");
    expect(() => montarNfe(nota([{ ...item, csosn: null, cstIcms: "20", aliquotaIcms: 18 }], 3))).toThrow(/redução/);
  });
});

describe("veículo é só da empresa em que foi cadastrado", () => {
  it("não aparece na lista de produtos nem na de veículos de outra empresa do grupo", async () => {
    await prod.salvarProduto(dados({ lojas: ["loja-veiculos"] }), null);
    await prod.salvarProduto(dados({ codigo: "P1", nome: "Filtro de óleo", veiculo: undefined, quantidadeInicial: "", lojas: ["loja-pecas"] }), null);
    const nomes = async (loja: string) => naLoja(loja, async () => (await prisma.produto.findMany({ where: await whereProdutos({}), orderBy: { codigo: "asc" } })).map((p) => p.codigo));
    expect(await nomes("loja-pecas")).toEqual(["P1"]);
    expect(await nomes("loja-veiculos")).toEqual(["V1"]);
    expect((await naLoja("loja-pecas", () => listarVeiculos({ sit: "todos" }))).linhas).toHaveLength(0);
    expect((await naLoja("loja-veiculos", () => listarVeiculos({ sit: "todos" }))).linhas).toHaveLength(1);
  });
});

describe("menu da loja de veículos", () => {
  it("Veículos só aparece na empresa marcada como loja de veículos", () => {
    const itens = (o?: { veiculos?: boolean }) => menuDoPapel("ADMIN", undefined, o).find((g) => g.rotulo === "Itens")!.filhos!.map((f) => f.rotulo);
    expect(itens()).not.toContain("Veículos");
    expect(itens({ veiculos: true })[0]).toBe("Veículos");
  });
});
