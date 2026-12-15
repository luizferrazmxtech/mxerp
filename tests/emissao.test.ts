import { LOJA_ATUAL } from "@/lib/empresa/loja";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pfxDeTeste } from "./helpers/certificado-teste";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const est = await import("@/lib/estoque/estoque");
const vendas = await import("@/lib/vendas/vendas");
const { garantirPadroes } = await import("@/lib/financeiro/padroes");
const { lerCertificado } = await import("@/lib/fiscal/certificado");
const fiscal = await import("@/lib/fiscal/emissao");
const osSvc = await import("@/lib/os/os");
const { gzipB64, gunzipB64 } = await import("@/lib/fiscal/nfse");
type Transporte = import("@/lib/fiscal/sefaz").Transporte;

const { pfx, senha } = pfxDeTeste();
const cert = lerCertificado(pfx, senha);

const autoriza: Transporte = async (_u, acao, corpo) => {
  if (acao.endsWith("nfeRecepcaoEvento"))
    return `<E><retEvento><infEvento><cStat>135</cStat><xMotivo>Evento registrado</xMotivo><nProt>2</nProt></infEvento></retEvento></E>`;
  const chave = corpo.match(/Id="NFe(\d{44})"/)![1];
  return `<E><B><retEnviNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><cStat>104</cStat><xMotivo>Lote processado</xMotivo><protNFe versao="4.00"><infProt><tpAmb>2</tpAmb><verAplic>T</verAplic><chNFe>${chave}</chNFe><dhRecbto>2027-01-04T10:00:01-03:00</dhRecbto><nProt>135270000000001</nProt><digVal>abc=</digVal><cStat>100</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo></infProt></protNFe></retEnviNFe></B></E>`;
};

function xsdProc(xml: string) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "proc-")), "p.xml");
  fs.writeFileSync(f, xml);
  try { execFileSync("xmllint", ["--noout", "--schema", path.resolve("fiscal-schemas/nfe/procNFe_v4.00.xsd"), f], { stdio: "pipe" }); return "ok"; }
  catch (e) { return String((e as { stderr?: Buffer }).stderr); }
}

let prod: string, dinheiro: string;

beforeAll(() => execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" }));

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "NotaEvento","NotaFiscal","Empresa","OsItemServico","OsItemProduto","OsHistorico","OrdemServico","Servico","Lancamento","VendaPagamento","VendaItem","Venda","Reserva","MovimentoEstoque","Saldo","Produto","Local","Deposito","Pessoa","Sequencia","FormaPagamento","CategoriaFinanceira","ContaBancaria" CASCADE`);
  await prisma.empresa.create({ data: {
    razaoSocial: "MXTECH TESTE LTDA", cnpj: "12345678000195", inscricaoEstadual: "111111111111", logradouro: "Rua A", numero: "1",
    bairro: "Centro", cidade: "São Carlos", codigoMunicipio: "3548906", uf: "SP", cep: "13560000", cscId: "000001", cscToken: "CSCTESTE",
  } });
  const dep = await prisma.deposito.create({ data: { nome: "Loja" } });
  const loc = (await prisma.local.create({ data: { depositoId: dep.id, codigo: "A-01" } })).id;
  prod = (await prisma.produto.create({ data: { codigo: "CB", nome: "Cabo USB-C", precoVenda: 39, ncm: "85444200", localPadraoId: loc } })).id;
  await prisma.$transaction(async (tx) => { await est.entrada(tx, { produtoId: prod, localId: loc, quantidade: 10, origemTipo: "IMPLANTACAO" }); await garantirPadroes(tx); });
  dinheiro = (await prisma.formaPagamento.findUniqueOrThrow({ where: { empresaId_nome: { empresaId: LOJA_ATUAL, nome: "Dinheiro" } } })).id;
});

describe("emissão a partir da venda", () => {
  it("NFC-e autorizada guarda o XML de distribuição e numera em sequência", async () => {
    const v = await vendas.vendaBalcao({ itens: [{ produtoId: prod, quantidade: 3 }], desconto: 7, pagamentos: [{ formaPagamentoId: dinheiro, valor: 110 }] });
    const n = await fiscal.emitirNotaVenda(v.id, 65, { cert, transporte: autoriza });
    expect(n).toMatchObject({ status: "AUTORIZADA", numero: 1, protocolo: "135270000000001" });
    expect(Number(n.valorTotal)).toBe(110);
    expect(xsdProc(n.xml!)).toBe("ok");
    expect(n.xml).toContain("<qrCode>");
    await expect(fiscal.emitirNotaVenda(v.id, 65, { cert, transporte: autoriza })).rejects.toThrow(/Já existe nota autorizada/);
    const v2 = await vendas.vendaBalcao({ itens: [{ produtoId: prod, quantidade: 1 }], pagamentos: [{ formaPagamentoId: dinheiro, valor: 39 }] });
    expect((await fiscal.emitirNotaVenda(v2.id, 65, { cert, transporte: autoriza })).numero).toBe(2);
  });

  it("falha antes de chegar à SEFAZ devolve o número: a próxima nota usa o mesmo", async () => {
    const { NaoEnviadoError } = await import("@/lib/fiscal/certificado");
    const v = await vendas.vendaBalcao({ itens: [{ produtoId: prod, quantidade: 1 }], pagamentos: [{ formaPagamentoId: dinheiro, valor: 39 }] });
    const semConexao: Transporte = async () => { throw new NaoEnviadoError("Não foi possível conectar à SEFAZ: Unsupported PKCS12 PFX data"); };
    await expect(fiscal.emitirNotaVenda(v.id, 65, { cert, transporte: semConexao })).rejects.toThrow(/PKCS12/);
    expect(await prisma.notaFiscal.count({ where: { origemId: v.id } })).toBe(0); // não fica "enviada"
    expect((await fiscal.emitirNotaVenda(v.id, 65, { cert, transporte: autoriza })).numero).toBe(1);
  });

  it("certificado .pfx antigo (3DES) abre a conexão pelos PEM", async () => {
    const { conferirTls, opcoesTls } = await import("@/lib/fiscal/certificado");
    expect(() => conferirTls(cert)).not.toThrow();
    expect(opcoesTls(cert).cert).toContain("BEGIN CERTIFICATE");
  });

  it("rejeição fica registrada com o motivo", async () => {
    const v = await vendas.vendaBalcao({ itens: [{ produtoId: prod, quantidade: 1 }], pagamentos: [{ formaPagamentoId: dinheiro, valor: 39 }] });
    const rejeita: Transporte = async () => `<E><retEnviNFe><cStat>104</cStat><protNFe><infProt><cStat>778</cStat><xMotivo>Rejeicao: NCM inexistente</xMotivo></infProt></protNFe></retEnviNFe></E>`;
    const n = await fiscal.emitirNotaVenda(v.id, 65, { cert, transporte: rejeita });
    expect(n).toMatchObject({ status: "REJEITADA", motivo: "778 - Rejeicao: NCM inexistente" });
  });

  it("número de nota rejeitada é reaproveitado: a série não fica com buraco para inutilizar", async () => {
    const rejeita = (cStat: string, x: string): Transporte => async () => `<E><retEnviNFe><cStat>104</cStat><protNFe><infProt><cStat>${cStat}</cStat><xMotivo>${x}</xMotivo></infProt></protNFe></retEnviNFe></E>`;
    const venda = () => vendas.vendaBalcao({ itens: [{ produtoId: prod, quantidade: 1 }], pagamentos: [{ formaPagamentoId: dinheiro, valor: 39 }] });
    const v1 = await venda();
    const r1 = await fiscal.emitirNotaVenda(v1.id, 65, { cert, transporte: rejeita("938", "Rejeicao: Nao informada vBCSTRet") });
    expect(r1).toMatchObject({ status: "REJEITADA", numero: 1 });
    // a mesma venda corrigida sai com o mesmo número, na mesma linha
    const a1 = await fiscal.emitirNotaVenda(v1.id, 65, { cert, transporte: autoriza });
    expect(a1).toMatchObject({ status: "AUTORIZADA", numero: 1, id: r1.id });
    // rejeitada de outra venda: a próxima nota de qualquer venda usa o número dela
    const v2 = await venda();
    const r2 = await fiscal.emitirNotaVenda(v2.id, 65, { cert, transporte: rejeita("778", "Rejeicao: NCM inexistente") });
    expect(r2.numero).toBe(2);
    const v3 = await venda();
    const a3 = await fiscal.emitirNotaVenda(v3.id, 65, { cert, transporte: autoriza });
    expect(a3).toMatchObject({ status: "AUTORIZADA", numero: 2, origemId: v3.id });
    expect(await prisma.notaFiscal.count({ where: { origemId: v2.id } })).toBe(0);
    // duplicidade: o número já está na SEFAZ e não volta
    const v4 = await venda();
    expect((await fiscal.emitirNotaVenda(v4.id, 65, { cert, transporte: rejeita("539", "Rejeicao: Duplicidade de NF-e com diferenca na Chave de Acesso") })).numero).toBe(3);
    expect((await fiscal.emitirNotaVenda(v4.id, 65, { cert, transporte: autoriza })).numero).toBe(4);
  });

  it("SEFAZ sem resposta deixa a nota como enviada, bloqueia outra emissão e a consulta resolve", async () => {
    const v = await vendas.vendaBalcao({ itens: [{ produtoId: prod, quantidade: 1 }], pagamentos: [{ formaPagamentoId: dinheiro, valor: 39 }] });
    const caiu: Transporte = async () => { throw new Error("Tempo esgotado na comunicação com a SEFAZ"); };
    await expect(fiscal.emitirNotaVenda(v.id, 65, { cert, transporte: caiu })).rejects.toThrow(/Tempo esgotado/);
    const n = await prisma.notaFiscal.findFirstOrThrow({ where: { origemId: v.id } });
    expect(n.status).toBe("ENVIADA");
    // emitir de novo com outro número duplicaria a venda se a primeira tiver sido autorizada
    await expect(fiscal.emitirNotaVenda(v.id, 65, { cert, transporte: autoriza })).rejects.toThrow(/Consultar na SEFAZ/);
    const consulta: Transporte = async (_u, acao, corpo) => {
      expect(acao).toMatch(/nfeConsultaNF$/);
      const chave = corpo.match(/<chNFe>(\d{44})<\/chNFe>/)![1];
      return `<E><retConsSitNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><cStat>100</cStat><xMotivo>Autorizado</xMotivo><protNFe versao="4.00"><infProt><tpAmb>2</tpAmb><verAplic>T</verAplic><chNFe>${chave}</chNFe><dhRecbto>2027-01-04T10:00:01-03:00</dhRecbto><nProt>135270000000009</nProt><digVal>abc=</digVal><cStat>100</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo></infProt></protNFe></retConsSitNFe></E>`;
    };
    const c = await fiscal.consultarNota(n.id, { cert, transporte: consulta });
    expect(c).toMatchObject({ status: "AUTORIZADA", protocolo: "135270000000009" });
    expect(xsdProc(c.xml!)).toBe("ok");
    // lote em processamento (103) também espera a consulta; "não consta" (217) libera nova emissão
    const v2 = await vendas.vendaBalcao({ itens: [{ produtoId: prod, quantidade: 1 }], pagamentos: [{ formaPagamentoId: dinheiro, valor: 39 }] });
    const lote: Transporte = async () => `<E><retEnviNFe><cStat>103</cStat><xMotivo>Lote recebido com sucesso</xMotivo><infRec><nRec>1</nRec></infRec></retEnviNFe></E>`;
    expect((await fiscal.emitirNotaVenda(v2.id, 65, { cert, transporte: lote })).status).toBe("ENVIADA");
    const n2 = await prisma.notaFiscal.findFirstOrThrow({ where: { origemId: v2.id } });
    const naoConsta: Transporte = async () => `<E><retConsSitNFe><cStat>217</cStat><xMotivo>Rejeicao: NF-e nao consta na base de dados da SEFAZ</xMotivo></retConsSitNFe></E>`;
    expect((await fiscal.consultarNota(n2.id, { cert, transporte: naoConsta })).status).toBe("REJEITADA");
    expect((await fiscal.emitirNotaVenda(v2.id, 65, { cert, transporte: autoriza })).status).toBe("AUTORIZADA");
  });

  it("desconto geral de documento com peças e serviços é dividido entre NF-e e NFS-e", () => {
    expect(fiscal.dividirDesconto(100, 100, 20)).toEqual({ produtos: 10, servicos: 10 });
    // peça barata e serviço caro: a NF-e não fica negativa
    expect(fiscal.dividirDesconto(10, 100, 20)).toEqual({ produtos: 1.82, servicos: 18.18 });
    expect(fiscal.dividirDesconto(50, 0, 5)).toEqual({ produtos: 5, servicos: 0 });
  });

  it("NF-e exige cliente com documento e produto com NCM", async () => {
    const v = await vendas.vendaBalcao({ itens: [{ produtoId: prod, quantidade: 1 }], pagamentos: [{ formaPagamentoId: dinheiro, valor: 39 }] });
    await expect(fiscal.emitirNotaVenda(v.id, 55, { cert, transporte: autoriza })).rejects.toThrow(/CPF\/CNPJ/);
    await prisma.produto.update({ where: { id: prod }, data: { ncm: null } });
    const v2 = await vendas.vendaBalcao({ itens: [{ produtoId: prod, quantidade: 1 }], pagamentos: [{ formaPagamentoId: dinheiro, valor: 39 }] });
    await expect(fiscal.emitirNotaVenda(v2.id, 65, { cert, transporte: autoriza })).rejects.toThrow(/NCM/);
  });

  it("produto com CSOSN 500 leva o ST retido da compra, proporcional à quantidade (rejeição 938)", async () => {
    await prisma.produto.update({ where: { id: prod }, data: { csosn: "500", cfopInterno: "5405",
      stRetido: { vBCSTRet: 20, pST: 18, vICMSSubstituto: 2, vICMSSTRet: 1.6, vBCFCPSTRet: 0, pFCPSTRet: 0, vFCPSTRet: 0, data: "2099-01-01T00:00:00.000Z", chave: "x", nota: "1" } } });
    const v = await vendas.vendaBalcao({ itens: [{ produtoId: prod, quantidade: 3 }], pagamentos: [{ formaPagamentoId: dinheiro, valor: 117 }] });
    const n = await fiscal.emitirNotaVenda(v.id, 65, { cert, transporte: autoriza });
    expect(n.status).toBe("AUTORIZADA");
    expect(xsdProc(n.xml!)).toBe("ok");
    expect(n.xml).toContain("<CSOSN>500</CSOSN><vBCSTRet>60.00</vBCSTRet><pST>18.0000</pST><vICMSSubstituto>6.00</vICMSSubstituto><vICMSSTRet>4.80</vICMSSTRet>");
  });

  it("loja de veículos: usado leva placa/chassi no item; 0 km não sai em NFC-e", async () => {
    await prisma.veiculo.create({ data: { produtoId: prod, condicao: "USADO", marca: "Fiat", modelo: "Uno", anoFabricacao: 2015, anoModelo: 2016, placa: "ABC1234", chassi: "9BD15822AG6123456", renavam: "00639884962" } });
    const v = await vendas.vendaBalcao({ itens: [{ produtoId: prod, quantidade: 1 }], pagamentos: [{ formaPagamentoId: dinheiro, valor: 39 }] });
    const n = await fiscal.emitirNotaVenda(v.id, 65, { cert, transporte: autoriza });
    expect(n.status).toBe("AUTORIZADA");
    expect(xsdProc(n.xml!)).toBe("ok");
    expect(n.xml).toContain("<infAdProd>Marca/modelo: Fiat Uno | Ano fab/mod: 2015/2016 | Placa: ABC-1234 | Chassi: 9BD15822AG6123456 | RENAVAM: 00639884962</infAdProd>");
    await prisma.veiculo.update({ where: { produtoId: prod }, data: { condicao: "NOVO" } });
    const v2 = await vendas.vendaBalcao({ itens: [{ produtoId: prod, quantidade: 1 }], pagamentos: [{ formaPagamentoId: dinheiro, valor: 39 }] });
    await expect(fiscal.emitirNotaVenda(v2.id, 65, { cert, transporte: autoriza })).rejects.toThrow(/0 km.*NF-e/);
  });

  it("cancela nota autorizada", async () => {
    const v = await vendas.vendaBalcao({ itens: [{ produtoId: prod, quantidade: 1 }], pagamentos: [{ formaPagamentoId: dinheiro, valor: 39 }] });
    const n = await fiscal.emitirNotaVenda(v.id, 65, { cert, transporte: autoriza });
    const c = await fiscal.cancelarNota(n.id, "Cliente desistiu da compra", { cert, transporte: autoriza });
    expect(c.status).toBe("CANCELADA");
    expect(await prisma.notaEvento.count({ where: { notaId: n.id } })).toBe(1);
  });
});

describe("NFS-e da OS", () => {
  it("emite com os serviços da OS e cancela", async () => {
    await prisma.empresa.updateMany({ data: { inscricaoMunicipal: "12345" } });
    const cli = await prisma.pessoa.create({ data: { nome: "Condomínio", documento: "11222333000181" } });
    const sv = await prisma.servico.create({ data: { codigo: "INST", nome: "Instalação de rede", preco: 600, codigoTributacaoNacional: "140101", codigoNbs: "120012000" } });
    const o = await osSvc.criarOs({ clienteId: cli.id, equipamentos: [{ equipamento: "Rack" }] });
    await osSvc.adicionarServico(o.id, { servicoId: sv.id });
    await expect(fiscal.emitirNfseOs(o.id, { cert })).rejects.toThrow(/Conclua/);
    await osSvc.alterarSituacao(o.id, "CONCLUIDA");
    // recusada pela Sefin (DPS não registrada): a nova tentativa usa o mesmo número
    const recusada = await fiscal.emitirNfseOs(o.id, { cert, transporte: async () => ({ status: 400, corpo: JSON.stringify({ erros: [{ Codigo: "E1229", Descricao: "Xml não está utilizando codificação UTF-8." }] }) }) });
    expect(recusada).toMatchObject({ status: "REJEITADA", numero: 1 });
    let enviado = "";
    const n = await fiscal.emitirNfseOs(o.id, {
      cert,
      transporte: async (_m, _u, corpo) => {
        enviado = corpo!;
        return { status: 201, corpo: JSON.stringify({ chaveAcesso: "35489062".padEnd(50, "1"), nfseXmlGZipB64: gzipB64("<NFSe>ok</NFSe>") }) };
      },
    });
    expect(n).toMatchObject({ id: recusada.id, status: "AUTORIZADA", modelo: "NFSE", numero: 1, motivo: "NFS-e gerada" });
    expect(n.xml).toContain("<NFSe>ok</NFSe>");
    expect(Number(n.valorTotal)).toBe(600);
    expect(enviado).toContain("dpsXmlGZipB64");
    const c = await fiscal.cancelarNfse(n.id, 1, "Erro no valor do serviço informado", {
      cert, transporte: async () => ({ status: 201, corpo: JSON.stringify({ eventoXmlGZipB64: gzipB64("<evento/>") }) }),
    });
    expect(c.status).toBe("CANCELADA");
  });

  it("emite sem inscrição municipal, e com IM cadastrada mas marcada para não enviar", async () => {
    const cli = await prisma.pessoa.create({ data: { nome: "Condomínio", documento: "11222333000181" } });
    const sv = await prisma.servico.create({ data: { codigo: "INST", nome: "Instalação", preco: 300, codigoTributacaoNacional: "140101", codigoNbs: "120012000" } });
    const o = await osSvc.criarOs({ clienteId: cli.id, equipamentos: [{ equipamento: "Rack" }] });
    await osSvc.adicionarServico(o.id, { servicoId: sv.id });
    await osSvc.alterarSituacao(o.id, "CONCLUIDA");
    let xml = "";
    const transporte = async (_m: string, _u: string, corpo: string | null) => {
      xml = gunzipB64(JSON.parse(corpo!).dpsXmlGZipB64);
      return { status: 400, corpo: JSON.stringify({ erros: [{ Codigo: "E9999", Descricao: "teste" }] }) };
    };
    await prisma.empresa.updateMany({ data: { inscricaoMunicipal: null } });
    await fiscal.emitirNfseOs(o.id, { cert, transporte });
    expect(xml).toContain("<prest>");
    expect(xml).not.toContain("<IM>");
    await prisma.empresa.updateMany({ data: { inscricaoMunicipal: "12345", configNfse: { enviarIm: false } } });
    await fiscal.emitirNfseOs(o.id, { cert, transporte });
    expect(xml).not.toContain("<IM>");
    await prisma.empresa.updateMany({ data: { configNfse: {} } });
    await fiscal.emitirNfseOs(o.id, { cert, transporte });
    expect(xml).toContain("<IM>12345</IM>");
  });

  it("exige código de tributação nacional no serviço", async () => {
    await prisma.empresa.updateMany({ data: { inscricaoMunicipal: "12345" } });
    const cli = await prisma.pessoa.create({ data: { nome: "X" } });
    const sv = await prisma.servico.create({ data: { codigo: "V", nome: "Visita", preco: 100 } });
    const o = await osSvc.criarOs({ clienteId: cli.id });
    await osSvc.adicionarServico(o.id, { servicoId: sv.id });
    await osSvc.alterarSituacao(o.id, "CONCLUIDA");
    await expect(fiscal.emitirNfseOs(o.id, { cert })).rejects.toThrow(/código de tributação nacional/);
  });

  it("IBS/CBS: competência 2027 leva o grupo (visita técnica = 050102); antes disso, DPS 1.00 sem o grupo", async () => {
    const cli = await prisma.pessoa.create({ data: { nome: "Condomínio", documento: "11222333000181" } });
    const sv = await prisma.servico.create({ data: { codigo: "MAN", nome: "Manutenção de computadores", preco: 300, codigoTributacaoNacional: "140101", codigoNbs: "120012000" } });
    const o = await osSvc.criarOs({ clienteId: cli.id, tipoAtendimento: "VISITA", descricaoVisita: "Visita" } as never);
    await osSvc.adicionarServico(o.id, { servicoId: sv.id });
    await osSvc.alterarSituacao(o.id, "CONCLUIDA");
    let xml = "";
    const transporte = async (_m: string, _u: string, corpo: string | null) => {
      xml = gunzipB64(JSON.parse(corpo!).dpsXmlGZipB64);
      return { status: 400, corpo: JSON.stringify({ erros: [{ Codigo: "E9999", Descricao: "teste" }] }) };
    };
    await prisma.ordemServico.update({ where: { id: o.id }, data: { saida: new Date("2027-01-05T15:00:00Z"), tipoAtendimento: "VISITA" } });
    await fiscal.emitirNfseOs(o.id, { cert, transporte, agora: new Date("2027-01-05T16:00:00Z") });
    expect(xml).toContain('versao="1.01"');
    expect(xml).toContain("<cIndOp>050102</cIndOp>");
    expect(xml).toContain("<CST>000</CST><cClassTrib>000001</cClassTrib>");
    await prisma.ordemServico.update({ where: { id: o.id }, data: { saida: new Date("2026-12-09T15:00:00Z"), tipoAtendimento: "MANUTENCAO" } });
    await fiscal.emitirNfseOs(o.id, { cert, transporte, agora: new Date("2026-12-09T16:00:00Z") });
    expect(xml).toContain('versao="1.00"');
    expect(xml).not.toContain("IBSCBS");
    await prisma.empresa.updateMany({ data: { configNfse: { ibsCbs: "sempre" } } });
    await fiscal.emitirNfseOs(o.id, { cert, transporte, agora: new Date("2026-12-09T16:00:00Z") });
    expect(xml).toContain("<cIndOp>050101</cIndOp>");
  });

  it("teste de IBS/CBS vai à produção restrita, série 49999, sem gravar nota", async () => {
    const { testarIbsCbsProducaoRestrita } = await import("@/lib/fiscal/testeIbsCbs");
    const e = await prisma.empresa.findFirstOrThrow();
    await prisma.servico.create({ data: { codigo: "MAN", nome: "Manutenção de computadores", preco: 300, codigoTributacaoNacional: "140101", codigoNbs: "120012000" } });
    let url = "", xml = "";
    const r = await testarIbsCbsProducaoRestrita(e.id, { cert, agora: new Date("2026-12-09T16:00:00Z"), transporte: async (_m, u, corpo) => {
      url = u; xml = gunzipB64(JSON.parse(corpo!).dpsXmlGZipB64);
      return { status: 201, corpo: JSON.stringify({ chaveAcesso: "3".padEnd(50, "1") }) };
    } });
    expect(url).toContain("producaorestrita");
    expect(xml).toContain("<tpAmb>2</tpAmb>");
    expect(xml).toContain("<serie>49999</serie>");
    expect(xml).toContain("<cClassTrib>000001</cClassTrib>");
    expect(r).toMatchObject({ ok: true });
    expect(r.mensagem).toMatch(/cIndOp 050101/);
    expect(await prisma.notaFiscal.count()).toBe(0);
  });

  it("exige a NBS do serviço (reforma tributária) antes de ir à Sefin", async () => {
    await prisma.empresa.updateMany({ data: { inscricaoMunicipal: "12345" } });
    const cli = await prisma.pessoa.create({ data: { nome: "X" } });
    const sv = await prisma.servico.create({ data: { codigo: "V", nome: "Visita técnica", preco: 100, codigoTributacaoNacional: "140101" } });
    const o = await osSvc.criarOs({ clienteId: cli.id });
    await osSvc.adicionarServico(o.id, { servicoId: sv.id });
    await osSvc.alterarSituacao(o.id, "CONCLUIDA");
    await expect(fiscal.emitirNfseOs(o.id, { cert })).rejects.toThrow(/NBS dos serviços.*Visita técnica/);
    expect(await prisma.notaFiscal.count()).toBe(0);
  });
});
