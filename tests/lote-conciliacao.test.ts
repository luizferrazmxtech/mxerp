import { describe, expect, it } from "vitest";
import { confirmarEmPartes, mensagemDoLote, PARTE_INICIAL, proximaParte, type ResultadoLote } from "@/lib/financeiro/loteConciliacao";
import { nomeDoArquivo } from "@/lib/ui/nomeDoArquivo";
import { resumoUmPorVez, rodarUmPorVez } from "@/lib/ui/umPorVez";

const feito = (parte: string[], erros: string[] = []): ResultadoLote => ({ baixadas: parte.length - erros.length, lancadas: 0, erros, feitos: parte.slice(erros.length) });

describe("conciliação em lote enviada em partes (barra com a conta de verdade)", () => {
  it("envia tudo, uma parte depois da outra, e só a última manda atualizar a tela", async () => {
    const itens = Array.from({ length: 137 }, (_, i) => `t${i}`);
    const partes: { n: number; ultima: boolean }[] = [];
    const andamento: number[] = [];
    let relogio = 0;
    const r = await confirmarEmPartes(itens, async (parte, ultima) => { partes.push({ n: parte.length, ultima }); relogio += 600; return feito(parte); },
      (f) => andamento.push(f), { agora: () => relogio });
    expect(partes.reduce((s, p) => s + p.n, 0)).toBe(137);
    expect(partes[0].n).toBe(PARTE_INICIAL);
    expect(partes.filter((p) => p.ultima)).toHaveLength(1);
    expect(partes[partes.length - 1].ultima).toBe(true);
    expect(andamento[0]).toBe(0);
    expect(andamento[andamento.length - 1]).toBe(137);
    expect([...andamento].sort((a, b) => a - b)).toEqual(andamento); // só anda para a frente
    expect(new Set(r.feitos).size).toBe(137);
    expect(r).toMatchObject({ ok: true, parou: false, mensagem: "137 contas baixadas." });
  });

  it("soma os erros das partes na mensagem final, como no pedido único", async () => {
    const itens = Array.from({ length: 30 }, (_, i) => `t${i}`);
    let vez = 0;
    const r = await confirmarEmPartes(itens, async (parte) => feito(parte, vez++ === 1 ? ["conta já baixada"] : []), () => {});
    expect(r.ok).toBe(false);
    expect(r.parou).toBe(false);
    expect(r.feitos).toHaveLength(29);
    expect(r.mensagem).toBe("29 contas baixadas. 1 com erro: conta já baixada");
  });

  it("para na parte que falhou ou não respondeu e diz até onde chegou", async () => {
    const itens = Array.from({ length: 50 }, (_, i) => `t${i}`);
    let vez = 0;
    const caiu = await confirmarEmPartes(itens, async (parte) => { if (vez++ === 2) throw new Error("rede"); return feito(parte); }, () => {});
    expect(caiu.parou).toBe(true);
    expect(caiu.ok).toBe(false);
    expect(caiu.feitos.length).toBeGreaterThan(0);
    expect(caiu.feitos.length).toBeLessThan(50);
    expect(caiu.mensagem).toContain(`Parei em ${caiu.feitos.length} de 50 linhas`);

    vez = 0;
    const lento = await confirmarEmPartes(itens, (parte) => (vez++ === 1 ? new Promise<ResultadoLote>(() => {}) : Promise.resolve(feito(parte))), () => {}, { limiteMs: 30 });
    expect(lento.parou).toBe(true);
    expect(lento.feitos).toHaveLength(PARTE_INICIAL);
    expect(lento.mensagem).toContain("demorando");
  });

  it("ajusta o tamanho da parte ao tempo do servidor, dentro dos limites", () => {
    expect(proximaParte(10, 1200)).toBe(10);
    expect(proximaParte(10, 300)).toBe(40);
    expect(proximaParte(10, 20)).toBe(60); // teto
    expect(proximaParte(10, 30000)).toBe(5); // piso
    expect(proximaParte(10, 0)).toBe(20);
  });

  it("mensagem do lote", () => {
    expect(mensagemDoLote({ baixadas: 1, lancadas: 2, erros: [] })).toBe("1 conta baixada e 2 lançamentos avulsos.");
    expect(mensagemDoLote({ baixadas: 0, lancadas: 0, erros: ["a", "a", "b"] })).toBe("Nada conciliado. 3 com erro: a; b");
  });
});

describe("nome do arquivo baixado com barra", () => {
  it("usa o nome que o servidor mandou, com ou sem acento, ou o fim do endereço", () => {
    expect(nomeDoArquivo('attachment; filename="vendas.xlsx"', "/api/vendas/exportar?x=1")).toBe("vendas.xlsx");
    expect(nomeDoArquivo("attachment; filename=clientes.csv", "/api/x")).toBe("clientes.csv");
    expect(nomeDoArquivo("attachment; filename=\"a.csv\"; filename*=UTF-8''relat%C3%B3rio%20de%20lucro.xlsx", "/api/x")).toBe("relatório de lucro.xlsx");
    expect(nomeDoArquivo(null, "/api/contador/baixar?empresa=1&mes=2026-11")).toBe("baixar");
    expect(nomeDoArquivo("attachment", "https://erp.exemplo.com/api/notas/9/xml")).toBe("xml");
  });
});

describe("lote um por vez (NFS-e em massa, ciência das notas recebidas)", () => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  it("faz todos, conta de verdade, e o resumo diz quantos deram certo e o primeiro problema", async () => {
    const andou: number[] = [];
    const r = await rodarUmPorVez(ids, async (id) => (id === "c" ? { ok: false, mensagem: "Cliente sem endereço" } : id === "e" ? null : { ok: true, mensagem: "ok" }), (f) => andou.push(f));
    expect(andou).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(r).toEqual({ ok: 4, falhas: ["Cliente sem endereço", "sem resposta"], feitos: 6, total: 6, parou: "" });
    expect(resumoUmPorVez(r, "{ok} NFS-e autorizada(s).")).toBe("4 NFS-e autorizada(s). 2 com problema: Cliente sem endereço.");
    const tudoCerto = await rodarUmPorVez(ids, async () => ({ ok: true, mensagem: "" }), () => {});
    expect(resumoUmPorVez(tudoCerto, "Ciência registrada em {ok} nota(s).", "Os XMLs chegam sozinhos.")).toBe("Ciência registrada em 6 nota(s). Os XMLs chegam sozinhos.");
  });

  it("erro que se repete para o lote (quando pedido), queda do servidor e item sem resposta", async () => {
    const chamados: string[] = [];
    const repetido = await rodarUmPorVez(ids, async (id) => { chamados.push(id); return { ok: false, mensagem: "Certificado vencido" }; }, () => {}, { pararComErros: 3 });
    expect(chamados).toEqual(["a", "b", "c"]);
    expect(repetido).toMatchObject({ ok: 0, feitos: 3, parou: "erros" });
    expect(resumoUmPorVez(repetido, "Ciência registrada em {ok} nota(s).", "Depois.")).toBe("Ciência registrada em 0 nota(s). 3 com problema: Certificado vencido. Parei em 3 de 6.");
    // o erro no último item não é "parar no meio"
    expect((await rodarUmPorVez(["a"], async () => ({ ok: false, mensagem: "x" }), () => {}, { pararComErros: 1 })).parou).toBe("");
    const caiu = await rodarUmPorVez(ids, async (id) => { if (id === "b") throw new Error("Failed to fetch"); return { ok: true, mensagem: "" }; }, () => {});
    expect(caiu).toMatchObject({ ok: 5, falhas: ["Failed to fetch"], feitos: 6, parou: "" });
    const lento = await rodarUmPorVez(ids, (id) => (id === "c" ? new Promise(() => {}) : Promise.resolve({ ok: true, mensagem: "" })), () => {}, { limiteMs: 30 });
    expect(lento).toMatchObject({ ok: 2, feitos: 2, parou: "demorou" });
    expect(resumoUmPorVez(lento, "{ok} NFS-e autorizada(s).")).toContain("Parei em 2 de 6: atualize a página");
  });
});
