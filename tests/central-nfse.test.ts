import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;
process.env.CHAVE_SEGREDOS ??= "chave-de-teste-da-central-12345";

const { prisma } = await import("@/lib/db");
const { limparCacheLojas } = await import("@/lib/empresa/loja");
const { cifrar } = await import("@/lib/seguranca/segredos");
const { nfseParaCentral, danfseParaCentral, autorizadoCentral } = await import("@/lib/central/nfseCasa");
const { pfxDeTeste } = await import("./helpers/certificado-teste");

const { pfx, senha } = pfxDeTeste("36130603000155");

beforeAll(() => { execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" }); });
const limpar = async () => { await prisma.$executeRawUnsafe(`TRUNCATE "Empresa","Servico" CASCADE`); limparCacheLojas(); };
afterAll(limpar);
beforeEach(limpar);

describe("NFS-e da Central com a configuração da VFX", () => {
  it("entrega certificado, tributação e os serviços com código nacional da VFX (série dela para a Central não repetir)", async () => {
    const vfx = await prisma.empresa.create({ data: {
      razaoSocial: "VFX INFO SERVICE LTDA", cnpj: "36130603000155", codigoMunicipio: "3548906", inscricaoMunicipal: "999", ambienteNfse: "PRODUCAO", serieDps: 900,
      regimeTributario: "SIMPLES_NACIONAL", infCplNfse: "Grupo MXTECH", configNfse: { enviarIm: false, pTotTribSN: 6 },
      certificadoPfx: cifrar(pfx.toString("base64")), certificadoSenha: cifrar(senha),
    } });
    const outra = await prisma.empresa.create({ data: { razaoSocial: "MXTECH", cnpj: "11222333000181" } });
    await prisma.servico.createMany({ data: [
      { codigo: "S1", nome: "Licença de software", codigoTributacaoNacional: "01.05.01", codigoNbs: "115013000", aliquotaIss: 2 },
      { codigo: "S2", nome: "Só da MXTECH", codigoTributacaoNacional: "140101", lojas: [outra.id] },
      { codigo: "S3", nome: "Sem código", codigoTributacaoNacional: null },
    ] });
    const r = await nfseParaCentral("36.130.603/0001-55");
    expect(r).toMatchObject({ cnpj: "36130603000155", ambiente: 1, serieDps: 900, opSimpNac: 3, enviarIm: false, pTotTribSN: 6, natureza: 1, infCplNfse: "Grupo MXTECH", certificadoErro: null });
    expect(Buffer.from(r.certificado!.pfxB64, "base64").equals(pfx)).toBe(true);
    expect(r.certificado!.senha).toBe(senha);
    expect(r.servicos).toEqual([{ id: expect.any(String), nome: "Licença de software", cTribNac: "010501", cNBS: "115013000", aliquotaIss: 2, contratos: 0, ibsCbs: { cIndOp: "100301", cst: "000", cClassTrib: "000001" } }]);
    expect(r.ibsCbs).toBe("auto");
    expect(vfx.id).toBeTruthy();
  });

  it("sem certificado diz o motivo; empresa que não existe dá erro", async () => {
    await prisma.empresa.create({ data: { razaoSocial: "VFX INFO SERVICE LTDA", cnpj: "36130603000155" } });
    const r = await nfseParaCentral("36130603000155");
    expect(r.certificado).toBeNull();
    expect(r.certificadoErro).toBeTruthy();
    await expect(nfseParaCentral("99888777000100")).rejects.toThrow(/não cadastrada/);
  });

  it("só atende com o CRON_SECRET", () => {
    process.env.CRON_SECRET = "segredo-da-mxtech";
    expect(autorizadoCentral(new Request("http://x", { headers: { authorization: "Bearer segredo-da-mxtech" } }))).toBe(true);
    expect(autorizadoCentral(new Request("http://x", { headers: { authorization: "Bearer outro" } }))).toBe(false);
    expect(autorizadoCentral(new Request("http://x"))).toBe(false);
  });

  it("monta o DANFSe do XML", async () => {
    const xml = `<NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.00"><infNFSe Id="NFS35489062236130603000155000000000002782611849262711"><nNFSe>1</nNFSe>
<emit><CNPJ>36130603000155</CNPJ><xNome>VFX INFO SERVICE LTDA</xNome></emit><valores><vLiq>150.00</vLiq></valores>
<DPS versao="1.00"><infDPS Id="DPS1"><serie>901</serie><nDPS>1</nDPS><toma><CNPJ>11222333000181</CNPJ><xNome>RITA</xNome></toma>
<serv><cServ><cTribNac>010501</cTribNac><xDescServ>Licença</xDescServ></cServ></serv><valores><vServPrest><vServ>150.00</vServ></vServPrest></valores></infDPS></DPS></infNFSe></NFSe>`;
    const pdf = await danfseParaCentral("36130603000155", xml);
    expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });
});
