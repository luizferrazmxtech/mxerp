import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { prisma } from "@/lib/db";
import { processar } from "@/lib/faturas";
import { usarTransporteDeTeste, type Mensagem } from "@/lib/email";
import { salvar } from "@/lib/config";
import { descricaoDaFatura, emitirNfseFatura, NFSE_PADRAO, salvarConfigNfse, validarConfigNfse, type DepsNfse } from "@/lib/notas";
import { gunzipB64, gzipB64 } from "@/lib/nfse/dps";
import { lerCertificado } from "@/lib/nfse/certificado";
import { pfxDeTeste } from "./helpers/certificado-teste";

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const emails: Mensagem[] = [];
const { pfx, senha } = pfxDeTeste("12345678000195");
const cert = lerCertificado(pfx, senha);

/** Sefin falsa: guarda as DPS recebidas; `recusar` devolve um erro na próxima emissão. */
function sefin() {
  const dps: string[] = [];
  const registradas = new Map<string, string>();
  const estado = { recusar: null as string | null, cair: false, n: 100 };
  const transporte: DepsNfse["transporte"] = async (metodo, url, corpo) => {
    if (metodo === "POST" && url.endsWith("/nfse")) {
      const xml = gunzipB64(JSON.parse(corpo!).dpsXmlGZipB64);
      dps.push(xml);
      if (estado.recusar) { const m = estado.recusar; estado.recusar = null; return { status: 400, corpo: JSON.stringify({ erros: [{ Codigo: m, Descricao: "recusada" }] }) }; }
      const id = xml.match(/Id="(DPS\d+)"/)![1];
      const chave = String(++estado.n).padStart(50, "1");
      registradas.set(id, chave);
      if (estado.cair) { estado.cair = false; throw new Error("socket hang up"); } // registrou, mas a resposta se perdeu
      return { status: 201, corpo: JSON.stringify({ chaveAcesso: chave, nfseXmlGZipB64: gzipB64(`<NFSe><nNFSe>${estado.n}</nNFSe>${xml}</NFSe>`) }) };
    }
    const m = url.match(/\/dps\/(DPS\d+)$/);
    if (metodo === "GET" && m) return registradas.has(m[1]) ? { status: 200, corpo: JSON.stringify({ chaveAcesso: registradas.get(m[1]) }) } : { status: 404, corpo: "{}" };
    if (metodo === "GET" && /\/nfse\/\d+$/.test(url)) return { status: 200, corpo: JSON.stringify({ nfseXmlGZipB64: gzipB64("<NFSe><nNFSe>555</nNFSe></NFSe>") }) };
    return { status: 404, corpo: "" };
  };
  const deps: DepsNfse = { cert, transporte, ibge: async () => "3550308", transporteBinario: async () => ({ status: 200, corpo: Buffer.from("%PDF-1.4 danfse") }) };
  return { dps, registradas, estado, deps };
}

beforeAll(() => {
  execSync("npx prisma migrate deploy", { stdio: "ignore", env: { ...process.env } });
  usarTransporteDeTeste(async (m) => { emails.push(m); });
});

beforeEach(async () => {
  emails.length = 0;
  await prisma.$executeRawUnsafe('TRUNCATE "NotaServico", "Fatura", "Tarefa", "Cliente", "Plano", "Configuracao" CASCADE');
  await salvar("geral", { urlPublica: "https://central.teste", nomeEmpresa: "MXTECH", multaPct: 2, jurosMesPct: 1 });
});

async function configurar(extra: Partial<Parameters<typeof salvarConfigNfse>[0]> = {}) {
  const { certificadoCifrado: _a, senhaCifrada: _b, certificadoValidoAte: _c, certificadoCnpj: _d, ...base } = NFSE_PADRAO;
  return salvarConfigNfse({ ...base, automatica: true, cnpj: "", codigoMunicipio: "3550308", cTribNac: "010501", inscricaoMunicipal: "123", pfx, senha, ...extra });
}

async function cliente() {
  const p = await prisma.plano.create({ data: { nome: "Pro", valorMensal: 150, maxEmpresas: 1, maxUsuarios: 3 } });
  return prisma.cliente.create({ data: {
    slug: "rita", nome: "RITA DE CASSIA PACKER LTDA", documento: "11222333000181", email: "fin@rita.com.br", dominio: "rita.mxtech.inf.br", planoId: p.id,
    logradouro: "Rua A", numero: "10", bairro: "Centro", cidade: "São Paulo", uf: "SP", cep: "01001000",
    diaVencimento: 10, inicioCobranca: d("2026-12-01"), situacao: "ATIVO", licencaToken: "token-de-licenca-do-cliente-0001",
  } });
}

describe("NFS-e das mensalidades", () => {
  it("configuração: série própria na faixa de sistema próprio e CNPJ vindo do certificado", async () => {
    const c = await configurar();
    expect(c).toMatchObject({ cnpj: "12345678000195", certificadoCnpj: "12345678000195", serie: 901 });
    expect(c.certificadoCifrado).not.toContain("MII");
    expect(() => validarConfigNfse({ ...c, serie: 70000 })).toThrow(/1 a 49999/);
    expect(() => validarConfigNfse({ ...c, serie: 900 })).toThrow(/900 é a da VFX/);
    await expect(configurar({ cnpj: "99888777000100" })).rejects.toThrow(/certificado é do CNPJ/);
  });

  it("descrição com o mês, o cliente e o plano", () => {
    expect(descricaoDaFatura("Licença MXERP {mes} - {plano} - {cliente} - {valor}", { competencia: "2026-12", vencimento: d("2026-12-10"), valor: 150 }, { nome: "Rita" }, "Pro"))
      .toBe("Licença MXERP 12/2026 - Pro - Rita - R$ 150,00");
  });

  it("emite sozinha ao gerar a mensalidade, na série da Central, manda por e-mail e não repete", async () => {
    await configurar();
    await cliente();
    const s = sefin();
    const r = await processar({ cliente: null, hoje: d("2026-12-01"), nfse: s.deps });
    expect(r).toMatchObject({ criadas: 1, notas: 1, erros: [] });
    expect(s.dps).toHaveLength(1);
    expect(s.dps[0]).toContain("<serie>901</serie>");
    expect(s.dps[0]).toContain("<nDPS>1</nDPS>");
    expect(s.dps[0]).toMatch(/<cMun>3550308<\/cMun>/); // endereço do tomador com o IBGE pelo CEP
    const n = await prisma.notaServico.findFirstOrThrow();
    expect(n).toMatchObject({ situacao: "AUTORIZADA", serie: 901, numero: 1, numeroNfse: 101 });
    const email = emails.find((e) => e.assunto.startsWith("Nota fiscal"));
    expect(email?.anexos?.map((a) => a.nome)).toEqual(["NFSe-101.pdf", "NFSe-101.xml"]);
    expect((await prisma.fatura.findFirstOrThrow()).nfseMsg).toMatch(/NFS-e nº 101 autorizada e enviada/);
    const r2 = await processar({ cliente: null, hoje: d("2026-12-02"), nfse: s.deps });
    expect(r2.notas).toBe(0);
    expect(s.dps).toHaveLength(1);
    await expect(emitirNfseFatura(n.faturaId, s.deps)).rejects.toThrow(/já tem NFS-e nº 101/);
  });

  it("'só depois de paga' espera o pagamento", async () => {
    await configurar({ quando: "PAGAR" });
    await cliente();
    const s = sefin();
    expect((await processar({ cliente: null, hoje: d("2026-12-01"), nfse: s.deps })).notas).toBe(0);
    await prisma.fatura.updateMany({ data: { situacao: "PAGA", pagaEm: d("2026-12-05") } });
    expect((await processar({ cliente: null, hoje: d("2026-12-05"), nfse: s.deps })).notas).toBe(1);
  });

  it("recusada: tenta de novo com o mesmo número; registrada (E0014) leva outro; caiu depois de enviar acha a nota pela DPS", async () => {
    await configurar({ automatica: false, numeroInicial: 50 });
    await cliente();
    const s = sefin();
    await processar({ cliente: null, hoje: d("2026-12-01"), nfse: s.deps });
    const f = await prisma.fatura.findFirstOrThrow();

    s.estado.recusar = "E0312";
    expect((await emitirNfseFatura(f.id, s.deps)).situacao).toBe("REJEITADA");
    expect((await prisma.fatura.findFirstOrThrow()).nfseMsg).toMatch(/E0312/);
    s.estado.recusar = "E0014";
    expect(await emitirNfseFatura(f.id, s.deps)).toMatchObject({ situacao: "REJEITADA", numero: 50 }); // mesmo número
    // a DPS 50 foi registrada: a próxima vai com 51; a conexão cai depois do envio
    s.estado.cair = true;
    await expect(emitirNfseFatura(f.id, s.deps)).rejects.toThrow(/hang up/);
    const enviadas = s.dps.length;
    const n = await emitirNfseFatura(f.id, s.deps);
    expect(n).toMatchObject({ situacao: "AUTORIZADA", numero: 51, numeroNfse: 555 });
    expect(s.dps).toHaveLength(enviadas); // não mandou de novo
    expect(await prisma.notaServico.count()).toBe(2);
  });
});
