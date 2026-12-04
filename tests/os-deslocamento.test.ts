import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const tr = await import("@/lib/os/trabalho");
const de = await import("@/lib/os/deslocamento");
type U = import("@/lib/os/tecnico").UsuarioTecnico;

let osId = "";
let ana: U, beto: U;

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

const usuario = async (nome: string, papel: U["papel"]): Promise<U> => {
  const x = await prisma.usuario.upsert({ where: { email: `${nome}@desloc.test` }, update: { papel }, create: { nome, email: `${nome}@desloc.test`, papel, tecnico: papel === "TECNICO" } });
  return { id: x.id, nome: x.nome, papel };
};

beforeEach(async () => {
  await prisma.$executeRawUnsafe(`TRUNCATE "OsDeslocamento","OsTrabalho","OsHistorico","OrdemServico","Equipe","Pessoa" CASCADE`);
  ana = await usuario("ana", "TECNICO");
  beto = await usuario("beto", "TECNICO");
  const cli = await prisma.pessoa.create({ data: { nome: "Cliente", cliente: true } });
  osId = (await prisma.ordemServico.create({ data: { numero: 9101, clienteId: cli.id, tecnicoIds: [ana.id], tipoAtendimento: "VISITA" } })).id;
});

const t0 = new Date("2026-12-03T12:00:00Z");
const mais = (min: number) => new Date(t0.getTime() + min * 60000);
// loja no centro de Fortaleza e um cliente a uns 5 km
const loja = { lat: -3.7319, lng: -38.5267, precisao: 15 };
const cliente = { lat: -3.7400, lng: -38.4820, precisao: 20 };

describe("deslocamento do técnico até o cliente", () => {
  it("percurso fecha ao iniciar o trabalho e não entra na mão de obra", async () => {
    await de.iniciarPercurso(ana, osId, loja, t0);
    await expect(de.iniciarPercurso(ana, osId, loja, mais(1))).rejects.toThrow(/já está em andamento/);
    let d = await de.resumoDeslocamento(osId);
    expect(d.emPercurso).toBe(true);
    expect((await tr.resumoTrabalho(osId)).estado).toBe("NAO_INICIADO");

    const r = await tr.iniciarTrabalho(ana, osId, mais(35), cliente);
    expect(r.percurso).toMatch(/Chegou no cliente: 35min de deslocamento/);
    d = await de.resumoDeslocamento(osId);
    expect(d.emPercurso).toBe(false);
    expect(d.fechadoMs).toBe(35 * 60000);
    expect(d.trechos[0].distanciaKm).toBeGreaterThan(4.5);
    expect(d.trechos[0].distanciaKm).toBeLessThan(5.5);

    await tr.pararTrabalho(ana, osId, { finalizar: true }, mais(95));
    expect((await tr.resumoTrabalho(osId)).fechadoMs).toBe(60 * 60000);
    const hist = (await prisma.osHistorico.findMany({ where: { osId }, orderBy: { createdAt: "asc" } })).map((h) => h.descricao);
    expect(hist[0]).toBe("Percurso iniciado");
    expect(hist.some((h) => /km em linha reta/.test(h))).toBe(true);
  });

  it("sem localização registra só o tempo; Cheguei encerra sem iniciar o trabalho", async () => {
    await de.iniciarPercurso(ana, osId, null, t0);
    const d = await de.encerrarPercurso(ana, osId, cliente, mais(20));
    expect(d.trechos[0]).toMatchObject({ motivo: "Chegou", distanciaKm: null });
    expect(d.trechos[0].destino).toMatchObject({ lat: cliente.lat });
    expect((await tr.resumoTrabalho(osId)).estado).toBe("NAO_INICIADO");
    await expect(de.encerrarPercurso(ana, osId, null, mais(21))).rejects.toThrow(/Nenhum percurso/);
  });

  it("iniciar percurso com o trabalho correndo pausa o trabalho com motivo Deslocamento", async () => {
    await tr.iniciarTrabalho(ana, osId, t0);
    const r = await de.iniciarPercurso(ana, osId, loja, mais(30));
    expect(r.pausouTrabalho).toBe(true);
    const t = await tr.resumoTrabalho(osId);
    expect(t.estado).toBe("PAUSADO");
    expect(t.trechos[0].motivo).toBe("Deslocamento");
    expect(t.fechadoMs).toBe(30 * 60000);
  });

  it("OS de equipamento para manutenção não tem percurso", async () => {
    await prisma.ordemServico.update({ where: { id: osId }, data: { tipoAtendimento: "MANUTENCAO" } });
    await tr.iniciarTrabalho(ana, osId, t0);
    await expect(de.iniciarPercurso(ana, osId, null, mais(5))).rejects.toThrow(/só existe na OS de visita/);
    expect((await tr.resumoTrabalho(osId)).estado).toBe("TRABALHANDO");
  });

  it("cancelar apaga o percurso aberto e só o técnico da OS mexe", async () => {
    await expect(de.iniciarPercurso(beto, osId, null, t0)).rejects.toThrow(/não é técnico/);
    await de.iniciarPercurso(ana, osId, null, t0);
    await de.cancelarPercurso(ana, osId, mais(2));
    expect((await de.resumoDeslocamento(osId)).trechos).toHaveLength(0);
  });

  it("valida a posição que vem do navegador", () => {
    expect(de.posicaoValida({ lat: -3.7, lng: -38.5, precisao: 12.6 })).toEqual({ lat: -3.7, lng: -38.5, precisao: 13 });
    expect(de.posicaoValida({ lat: "x", lng: 1 })).toBeNull();
    expect(de.posicaoValida({ lat: 0, lng: 0 })).toBeNull();
    expect(de.posicaoValida({ lat: 95, lng: 0 })).toBeNull();
    expect(de.posicaoValida(null)).toBeNull();
  });
});
