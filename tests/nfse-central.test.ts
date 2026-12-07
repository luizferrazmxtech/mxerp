import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { pfxDeTeste } from "./helpers/certificado-teste";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const { lerCertificado } = await import("@/lib/fiscal/certificado");
const { emitirNfseMensalidade } = await import("@/lib/central/nfse");
const { gunzipB64, gzipB64 } = await import("@/lib/fiscal/nfse");

const { pfx, senha } = pfxDeTeste();
const cert = lerCertificado(pfx, senha);

let servicoId = "";
beforeAll(() => execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" }));
beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "NotaEvento","NotaFiscal","Empresa","Servico","Sequencia" CASCADE`);
  await prisma.empresa.create({ data: {
    razaoSocial: "MXTECH TESTE LTDA", cnpj: "12345678000195", inscricaoEstadual: "111111111111", logradouro: "Rua A", numero: "1",
    bairro: "Centro", cidade: "São Carlos", codigoMunicipio: "3548906", uf: "SP", cep: "13560000", serieDps: 1,
  } });
  servicoId = (await prisma.servico.create({ data: { codigo: "LIC", nome: "Licença de uso do MXERP", preco: 150, codigoTributacaoNacional: "010501" } })).id;
});

const pedido = (faturaId = "fat1") => ({
  faturaId, empresaCnpj: "12.345.678/0001-95", servicoId, serieDps: 900, valor: 150, competencia: "2026-12", referencia: "Mensalidade do sistema MXERP 12/2026",
  tomador: { documento: "11222333000181", nome: "RITA DE CASSIA PACKER LTDA", email: "x@example.com", telefone: null, cep: null, logradouro: null, numero: null, complemento: null, bairro: null, cidade: null, uf: null },
});

describe("NFS-e das mensalidades da Central", () => {
  it("sai na série da Central, com numeração própria, e não duplica", async () => {
    let xml = "", k = 0;
    const transporte = async (_m: string, _u: string, corpo: string | null) => {
      xml = gunzipB64(JSON.parse(corpo!).dpsXmlGZipB64);
      return { status: 201, corpo: JSON.stringify({ chaveAcesso: `35489062${++k}`.padEnd(50, "1"), nfseXmlGZipB64: gzipB64("<NFSe><nNFSe>77</nNFSe></NFSe>") }) };
    };
    const r = await emitirNfseMensalidade(pedido(), { cert, transporte });
    expect(r).toMatchObject({ situacao: "AUTORIZADA", numero: 1 });
    expect(xml).toContain("<serie>900</serie>");
    expect(xml).toContain("Mensalidade do sistema MXERP 12/2026");
    const n = await prisma.notaFiscal.findFirstOrThrow({ where: { origemTipo: "CENTRAL", origemId: "fat1" } });
    expect(n).toMatchObject({ serie: 900, numero: 1, status: "AUTORIZADA", destinatarioNome: "RITA DE CASSIA PACKER LTDA" });
    // pedido repetido devolve a mesma nota, sem mandar de novo
    xml = "";
    expect(await emitirNfseMensalidade(pedido(), { cert, transporte })).toMatchObject({ situacao: "AUTORIZADA", numero: 1 });
    expect(xml).toBe("");
    // a série do dia a dia da empresa (1) continua sem nenhuma nota
    expect(await prisma.notaFiscal.count({ where: { serie: 1 } })).toBe(0);
    expect(await emitirNfseMensalidade(pedido("fat2"), { cert, transporte })).toMatchObject({ numero: 2 });
  });

  it("recusa a série que a empresa já usa e devolve a recusa da Sefin", async () => {
    await expect(emitirNfseMensalidade({ ...pedido(), serieDps: 1 }, { cert })).rejects.toThrow(/use outra série/);
    const r = await emitirNfseMensalidade(pedido(), { cert, transporte: async () => ({ status: 400, corpo: JSON.stringify({ erros: [{ Codigo: "E9999", Descricao: "teste" }] }) }) });
    expect(r.situacao).toBe("REJEITADA");
    expect(r.motivo).toContain("E9999");
  });
});
