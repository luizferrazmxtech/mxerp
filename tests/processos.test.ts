import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fork, type ChildProcess } from "node:child_process";
import { criarRele, quantosProcessos } from "../scripts/iniciar.mjs";
import { avisarIrmaos, perguntarAosIrmaos, receberDosIrmaos, temIrmaos } from "@/lib/processos/irmaos";
import { juntarEstados, novoEstado, registrar, registrarTravada, resumir, soltar } from "@/lib/desempenho/medidor";

// Três processos de verdade (tests/apoio/irmao.ts) ligados pelo mesmo repasse que o scripts/iniciar.mjs usa.
const rele = criarRele();
const filhos: ChildProcess[] = [];
let seq = 0;
const pedir = (i: number, teste: string, extra: Record<string, unknown> = {}) => new Promise<unknown>((resolve, reject) => {
  const id = ++seq;
  const ouvir = (m: unknown) => {
    const r = m as { resposta?: number; valor?: unknown };
    if (r?.resposta !== id) return;
    filhos[i].off("message", ouvir);
    resolve(r.valor);
  };
  filhos[i].on("message", ouvir);
  filhos[i].send({ teste, id, ...extra });
  setTimeout(() => reject(new Error(`o processo ${i} não respondeu a "${teste}"`)), 8000).unref();
});
const esperar = async (cond: () => Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await cond()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error("não aconteceu a tempo"); };

beforeAll(async () => {
  await Promise.all([0, 1, 2].map((i) => new Promise<void>((resolve, reject) => {
    const f = fork("tests/apoio/irmao.ts", [], { execArgv: ["--import", "tsx"], env: { ...process.env, MXERP_PROCESSOS: "3", MXERP_PROCESSO: String(i) }, stdio: ["ignore", "inherit", "inherit", "ipc"] });
    filhos[i] = f;
    rele.entrar(i, f);
    f.on("message", (m) => { if ((m as { pronto?: boolean })?.pronto) resolve(); else rele.receber(i, m); });
    f.on("error", reject);
  })));
}, 30000);
afterAll(() => { for (const f of filhos) f.kill(); });

describe("vários processos por cliente", () => {
  it("quantos processos sobem: PROCESSOS entre 1 e 8, qualquer outra coisa é 1", () => {
    expect([undefined, "", "0", "-2", "abc", "1", "2", "3.9", "99"].map(quantosProcessos)).toEqual([1, 1, 1, 1, 1, 1, 2, 3, 8]);
  });

  it("sem irmãos (um processo só, ou fora do iniciar.mjs) nada é enviado e nada trava", async () => {
    // o próprio vitest roda em processo filho (tem process.send), mas sem MXERP_PROCESSOS não é um cliente com irmãos
    expect(temIrmaos()).toBe(false);
    expect(() => avisarIrmaos("sessoes")).not.toThrow();
    expect(await perguntarAosIrmaos("medidor")).toEqual([]);
    expect(() => receberDosIrmaos({ mx: "irmaos", tipo: "aviso", nome: "ninguem-ouve" })).not.toThrow();
    expect(() => receberDosIrmaos("qualquer coisa")).not.toThrow();
  });

  it("o aviso de um processo chega aos outros, e não volta para quem avisou", async () => {
    expect(await pedir(0, "tem")).toBe(true);
    expect(await Promise.all([0, 1, 2].map((i) => pedir(i, "memoria")))).toEqual(["dado do processo 0", "dado do processo 1", "dado do processo 2"]);
    await pedir(1, "avisar");
    await esperar(async () => (await pedir(0, "memoria")) !== "dado do processo 0" && (await pedir(2, "memoria")) !== "dado do processo 2");
    expect(await Promise.all([0, 1, 2].map((i) => pedir(i, "memoria")))).toEqual(['esquecido a pedido ({"quem":"1"})', "dado do processo 1", 'esquecido a pedido ({"quem":"1"})']);
  });

  it("a pergunta junta a resposta de todos os outros", async () => {
    const r = (await pedir(1, "perguntar")) as string[];
    expect(r.sort()).toEqual(['esquecido a pedido ({"quem":"1"})', 'esquecido a pedido ({"quem":"1"})']);
    expect(await pedir(0, "perguntar")).toHaveLength(2);
  });

  it("irmão que não responde a tempo fica de fora, sem segurar quem perguntou", async () => {
    const t = Date.now();
    expect(await pedir(0, "perguntar-demora", { limiteMs: 200 })).toEqual([]);
    expect(Date.now() - t).toBeLessThan(1500);
  });

  it("processo que saiu deixa de receber, e os outros seguem", async () => {
    filhos[2].kill();
    await new Promise((r) => filhos[2].once("exit", r));
    rele.sair(2);
    expect(await pedir(0, "perguntar")).toHaveLength(1);
  });
});

describe("medidor de desempenho com mais de um processo", () => {
  it("soma os números de cada processo e marca em qual deles foi a parada", () => {
    const a = novoEstado(1000), b = novoEstado(5000);
    registrar(a, { rota: "/vendas", empresa: "e1", tipo: "tela", ms: 100, status: 200, quando: 2000 });
    registrar(a, { rota: "/vendas", empresa: "e1", tipo: "tela", ms: 1500, status: 200, quando: 3000 });
    registrar(a, { rota: "/os", empresa: "e1", tipo: "tela", ms: 50, status: 500, quando: 3500 });
    registrar(b, { rota: "/vendas", empresa: "e1", tipo: "tela", ms: 300, status: 200, quando: 6000 });
    registrar(b, { rota: "/vendas", empresa: "e1", tipo: "tela", ms: 2500, status: 500, quando: 2500 });
    registrarTravada(a, 400, 2000); registrarTravada(b, 900, 1500); registrarTravada(b, 20, 1600);
    // viaja como JSON entre os processos
    const partes = JSON.parse(JSON.stringify([soltar(a, 1), soltar(b, 2)]));
    const t = juntarEstados(partes);
    expect([t.desde, t.pedidos, t.maiorTravadaMs]).toEqual([1000, 5, 900]);
    const vendas = t.linhas.get("tela|e1|/vendas")!;
    expect([vendas.n, vendas.totalMs, vendas.maxMs, vendas.erros]).toEqual([4, 4400, 2500, 1]);
    expect(vendas.faixas.reduce((s, v) => s + v, 0)).toBe(4);
    expect(t.linhas.get("tela|e1|/os")).toMatchObject({ n: 1, erros: 1 });
    expect(t.lentos.map((l) => [l.quando, l.ms])).toEqual([[2500, 2500], [3000, 1500]]);
    expect(t.travadas).toEqual([{ quando: 1500, ms: 900, processo: 2 }, { quando: 2000, ms: 400, processo: 1 }]);
    // o resumo sai igual ao de um estado só
    const r = resumir(t, new Map([["e1", "Loja"]]), 10, 61000);
    expect(r.linhas[0]).toMatchObject({ rota: "/vendas", empresa: "Loja", n: 4, maxMs: 2500, erros: 1 });
    expect(r.minutos).toBe(1);
    // os estados de origem não mudam ao somar
    expect(a.linhas.get("tela|e1|/vendas")!.n).toBe(2);
  });

  it("um processo só: as paradas não ganham marca de processo", () => {
    const a = novoEstado(1000);
    registrarTravada(a, 400, 2000);
    expect(juntarEstados([soltar(a, 1)]).travadas).toEqual([{ quando: 2000, ms: 400 }]);
  });
});
