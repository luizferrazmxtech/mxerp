import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";
import { prisma } from "@/lib/db";
import { processar } from "@/lib/faturas";
import { usarTransporteDeTeste, type Mensagem } from "@/lib/email";
import { salvar } from "@/lib/config";
import { descricaoDaFatura, emitirNfseFatura, enviaIbsCbs, pendenciasCasa, NFSE_PADRAO, salvarConfigNfse, validarConfigNfse, type DepsNfse, type NfseCasa } from "@/lib/notas";
import { gunzipB64, gzipB64 } from "@/lib/nfse/dps";
import { lerCertificado } from "@/lib/nfse/certificado";
import { pfxDeTeste } from "./helpers/certificado-teste";

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const emails: Mensagem[] = [];
const { pfx, senha } = pfxDeTeste("36130603000155");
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
  const deps: DepsNfse = {
    transporte, ibge: async () => "3550308", casa: async () => casaFalsa(),
    danfseCasa: async () => Buffer.from("%PDF-1.4 danfse com logo"), transporteBinario: async () => ({ status: 503, corpo: Buffer.from("") }),
  };
  return { dps, registradas, estado, deps };
}

/** A VFX como está no MXERP da MXTECH (o que /api/central/nfse devolve). */
function casaFalsa(o: Partial<NfseCasa> = {}): NfseCasa {
  return {
    razaoSocial: "VFX INFO SERVICE LTDA", cnpj: "36130603000155", inscricaoMunicipal: "999", codigoMunicipio: "3548906", telefone: null, email: "vfx@vfx.inf.br",
    ambiente: 1, serieDps: 900, infCplNfse: "Empresa do grupo MXTECH", opSimpNac: 3, regEspTrib: 0, enviarIm: false, apuracao: 1, pTotTribSN: 6,
    natureza: 1, tpImunidade: null, suspensao: null, certificado: { pfxB64: pfx.toString("base64"), senha, validoAte: cert.validoAte.toISOString(), cnpj: cert.cnpj }, certificadoErro: null,
    servicos: [{ id: "s1", nome: "Suporte mensal", cTribNac: "010701", cNBS: "115013000", aliquotaIss: 2, contratos: 3 }, { id: "s2", nome: "Licença de software", cTribNac: "010501", cNBS: "115013000", aliquotaIss: 2, contratos: 0 }],
    ...o,
  };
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

async function configurar(extra: Partial<Parameters<typeof salvarConfigNfse>[0]> = {}, casa = casaFalsa()) {
  return salvarConfigNfse({ ...NFSE_PADRAO, automatica: true, servicoId: "s2", ...extra }, { casa: async () => casa });
}

async function cliente(emitirNota = true) {
  const p = await prisma.plano.create({ data: { nome: "Pro", valorMensal: 150, maxEmpresas: 1, maxUsuarios: 3 } });
  return prisma.cliente.create({ data: {
    slug: "rita", nome: "RITA DE CASSIA PACKER LTDA", documento: "11222333000181", email: "fin@rita.com.br", dominio: "rita.mxtech.inf.br", planoId: p.id,
    logradouro: "Rua A", numero: "10", bairro: "Centro", cidade: "São Paulo", uf: "SP", cep: "01001000",
    diaVencimento: 10, inicioCobranca: d("2026-12-01"), situacao: "ATIVO", licencaToken: "token-de-licenca-do-cliente-0001", emitirNota,
  } });
}

describe("NFS-e das mensalidades", () => {
  it("configuração: só a série é da Central, diferente da série da VFX no MXERP; o resto vem do MXERP", async () => {
    const c = await configurar();
    expect(c).toMatchObject({ cnpjEmissora: "36130603000155", serie: 901 });
    expect(() => validarConfigNfse({ ...c, serie: 70000 })).toThrow(/1 a 49999/);
    await expect(configurar({ serie: 900 })).rejects.toThrow(/900 é a que a VFX INFO SERVICE LTDA usa no MXERP/);
    await expect(configurar({}, casaFalsa({ certificado: null, certificadoErro: "Envie o certificado A1" }))).rejects.toThrow(/certificado A1/);
    // desligada salva mesmo sem acesso ao MXERP
    await expect(salvarConfigNfse({ ...NFSE_PADRAO }, { casa: async () => { throw new Error("fora"); } })).resolves.toMatchObject({ automatica: false });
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
    expect(s.dps[0]).toContain("<CNPJ>36130603000155</CNPJ>");
    expect(s.dps[0]).not.toContain("<IM>"); // VFX: enviarIm desligado no MXERP (E0120)
    expect(s.dps[0]).toContain("<pTotTribSN>6.00</pTotTribSN>"); // ME/EPP (E0712)
    expect(s.dps[0]).toContain("<cTribNac>010501</cTribNac>");
    expect(s.dps[0]).toContain("Empresa do grupo MXTECH");
    expect(s.dps[0]).toContain("<nDPS>1</nDPS>");
    expect(s.dps[0]).toMatch(/<cMun>3550308<\/cMun>/); // endereço do tomador com o IBGE pelo CEP
    const n = await prisma.notaServico.findFirstOrThrow();
    expect(n).toMatchObject({ situacao: "AUTORIZADA", serie: 901, numero: 1, numeroNfse: 101, cnpjPrestador: "36130603000155" });
    const email = emails.find((e) => e.assunto.startsWith("Nota fiscal"));
    expect(email?.anexos?.map((a) => a.nome)).toEqual(["NFSe-101.pdf", "NFSe-101.xml"]);
    expect((await prisma.fatura.findFirstOrThrow()).nfseMsg).toMatch(/NFS-e nº 101 autorizada e enviada/);
    const r2 = await processar({ cliente: null, hoje: d("2026-12-02"), nfse: s.deps });
    expect(r2.notas).toBe(0);
    expect(s.dps).toHaveLength(1);
    await expect(emitirNfseFatura(n.faturaId, s.deps)).rejects.toThrow(/já tem NFS-e nº 101/);
  });

  it("IBS/CBS: vai com o cIndOp/cClassTrib que o MXERP calculou (DPS 1.01); sem NBS não emite", async () => {
    await configurar();
    await cliente();
    const s = sefin();
    const rtc = { cIndOp: "100301", cst: "000", cClassTrib: "000001" };
    const casa = casaFalsa({ ibsCbs: "sempre", servicos: casaFalsa().servicos.map((x) => ({ ...x, ibsCbs: rtc })) });
    await processar({ cliente: null, hoje: d("2026-12-01"), nfse: { ...s.deps, casa: async () => casa } });
    expect(s.dps[0]).toContain('versao="1.01"');
    expect(s.dps[0]).toContain("<IBSCBS><finNFSe>0</finNFSe><cIndOp>100301</cIndOp><indDest>0</indDest>");
    expect(pendenciasCasa(casaFalsa({ servicos: [{ ...casaFalsa().servicos[1], cNBS: null }] }), null).join()).toMatch(/NBS do serviço Licença de software/);
    // MXERP antigo (sem ibsCbs) e competência de 2026: DPS 1.00 de sempre
    expect(enviaIbsCbs(undefined, d("2026-12-01"))).toBe(false);
    expect(enviaIbsCbs(undefined, d("2027-01-02"))).toBe(true);
  });

  it("cliente sem 'Emitir NFS-e' no cadastro não gera nota", async () => {
    await configurar();
    await cliente(false);
    const s = sefin();
    expect(await processar({ cliente: null, hoje: d("2026-12-01"), nfse: s.deps })).toMatchObject({ criadas: 1, notas: 0, erros: [] });
    expect(s.dps).toHaveLength(0);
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
