import { describe, expect, it } from "vitest";

const conc = await import("@/lib/financeiro/conciliacao");

const vazio = conc.montarHistorico([], []);
const pix = (id: string, hora: string, valor: number) => ({
  id, data: new Date("2026-11-23T00:00:00Z"), dataHora: new Date(`2026-11-23T${hora}:00-03:00`), valor,
  descricao: "Pix recebido - Matheus Guerrero Geremias - Matheus Guerrero Geremias", conta: "INTER", contaBancariaId: "c1",
});
const venda = (id: string, hora: string | null, valor: number, formaPix: boolean | null = true) => ({
  id, tipo: "RECEBER" as const, valor, vencimento: new Date("2026-11-23T00:00:00Z"), descricao: `Venda de nº ${id}`,
  pessoa: "CONSUMIDOR", pessoaId: "consumidor", pessoaNomes: ["CONSUMIDOR"], categoriaId: "rec", centroCustoId: null,
  momentos: hora ? [new Date(`2026-11-23T${hora}:00-03:00`)] : [], formaPix,
});
const hoje = new Date("2026-11-25T00:00:00Z");

describe("Pix recebido × venda do balcão no mesmo horário", () => {
  it("mesmo valor minutos depois da venda vira sugestão de alta confiança, mesmo com outro pagador", () => {
    const [l] = conc.analisar([pix("t1", "18:42", 40)], [venda("9228", "18:38", 40)], vazio, [], hoje);
    expect(l.acao).toBe("BAIXAR");
    expect(l.lancamentoId).toBe("9228");
    expect(l.confianca).toBeGreaterThanOrEqual(80);
    expect(l.motivos.join(" ")).toContain("venda às 18:38 (Pix às 18:42)");
  });

  it("vale o momento da venda mais perto do Pix (a conta é refeita quando a venda é editada)", () => {
    const v = { ...venda("9228", "20:15", 40), momentos: [new Date("2026-11-23T20:15:00-03:00"), new Date("2026-11-23T18:35:00-03:00")] };
    const [l] = conc.analisar([pix("t1", "18:42", 40)], [v], vazio, [], hoje);
    expect(l.confianca).toBeGreaterThanOrEqual(80);
    expect(l.motivos.join(" ")).toContain("venda às 18:35");
  });

  it("perto mas fora da regra: diz o horário da venda para conferir", () => {
    const pixCedo = { ...pix("t1", "01:30", 40), dataHora: new Date("2026-11-23T01:30:00-03:00") };
    const [a] = conc.analisar([pixCedo], [{ ...venda("a", null, 40), momentos: [new Date("2026-11-22T23:00:00-03:00")] }], vazio, [], hoje);
    expect(a.candidatos[0].motivos.join(" ")).toContain("venda às 23:00, 2h30 do Pix");
    const [b] = conc.analisar([pix("t1", "18:42", 40)], [venda("b", "18:40", 40, false)], vazio, [], hoje);
    expect(b.candidatos[0].motivos.join(" ")).toContain("em outra forma de pagamento");
  });

  it("fora da tolerância, valor diferente, forma não Pix ou conta importada continua sem sugestão", () => {
    for (const v of [{ ...venda("a", null, 40), momentos: [new Date("2026-11-22T23:00:00-03:00")] }, venda("b", "18:40", 41), venda("c", "18:40", 40, false), venda("d", null, 40)]) {
      const [l] = conc.analisar([pix("t1", "18:42", 40)], [v], vazio, [], hoje);
      expect(l.confianca, v.id).toBeLessThanOrEqual(30);
    }
  });

  it("duas vendas do mesmo valor perto do Pix ficam para escolha manual", () => {
    const [l] = conc.analisar([pix("t1", "18:42", 40)], [venda("a", "18:35", 40), venda("b", "18:45", 40)], vazio, [], hoje);
    expect(l.confianca).toBeLessThan(60);
  });

  it("cada venda vai para um Pix só", () => {
    const [a, b] = conc.analisar([pix("t1", "18:42", 40), pix("t2", "18:50", 40)], [venda("a", "18:41", 40)], vazio, [], hoje);
    expect([a.lancamentoId, b.lancamentoId].filter(Boolean)).toEqual(["a"]);
  });

  it("forma Pix pelo código da nota ou pelo nome", () => {
    expect(conc.ehPix({ tPag: "17", nome: "Qualquer" })).toBe(true);
    expect(conc.ehPix({ tPag: "99", nome: "PIX Inter" })).toBe(true);
    expect(conc.ehPix({ tPag: "01", nome: "Dinheiro" })).toBe(false);
  });

  it("venda do PDV já recebida no Pix casa pelo horário, sem urgência de conta vencida (venda 9278, 01/12)", () => {
    const recebida = { ...venda("9278", "17:52", 179), jaRecebido: true };
    const [l] = conc.analisar([pix("t1", "17:55", 179)], [recebida], vazio, [], hoje);
    expect(l.lancamentoId).toBe("9278");
    expect(l.confianca).toBeGreaterThanOrEqual(80);
    expect(l.motivos.join(" ")).toContain("já recebida");
    expect(l.prazo).not.toContain("vencida");
    // já recebida em outro dia nem aparece (só confunde com as contas em aberto)
    const [m] = conc.analisar([pix("t1", "17:55", 179)], [{ ...venda("x", null, 179), momentos: [new Date("2026-11-21T15:00:00-03:00")], jaRecebido: true }], vazio, [], hoje);
    expect(m.candidatos).toHaveLength(0);
  });

  it("no empate, vem primeiro a conta de data mais perto da linha (não a mais antiga)", () => {
    const antiga = { ...venda("antiga", null, 179), vencimento: new Date("2026-09-30T00:00:00Z") };
    const perto = { ...venda("perto", null, 179), vencimento: new Date("2026-11-22T00:00:00Z") };
    const [l] = conc.analisar([pix("t1", "17:55", 179)], [antiga, perto], vazio, [], hoje);
    expect(l.candidatos.map((c) => c.lancamentoId)).toEqual(["perto", "antiga"]);
  });

  it("venda lançada longe do Pix, mas única do mesmo valor no dia: sugere com confiança média (vendas 9244/9245, 26/11)", () => {
    const [l] = conc.analisar([pix("t1", "11:12", 20)], [{ ...venda("9245", "13:05", 20), jaRecebido: true }, { ...venda("9244", "13:00", 10), jaRecebido: true }], vazio, [], hoje);
    expect(l.lancamentoId).toBe("9245");
    expect(l.confianca).toBeGreaterThanOrEqual(60);
    expect(l.confianca).toBeLessThan(80);
    expect(l.motivos.join(" ")).toContain("venda no mesmo dia às 13:05 (Pix às 11:12, 1h53)");
    // duas vendas do mesmo valor no dia: fica para escolha manual
    const [d] = conc.analisar([pix("t1", "11:12", 20)], [venda("a", "13:05", 20), venda("b", "16:00", 20)], vazio, [], hoje);
    expect(d.confianca).toBeLessThan(60);
  });

  it("venda do balcão registrada em dinheiro e Pix do mesmo valor na mesma hora: sugere pedindo para conferir a forma", () => {
    const dinheiro = { ...venda("9250", "18:40", 40, false), jaRecebido: true, formaNome: "Dinheiro" };
    const [l] = conc.analisar([pix("t1", "18:42", 40)], [dinheiro], vazio, [], hoje);
    expect(l.lancamentoId).toBe("9250");
    expect(l.confianca).toBe(60);
    expect(l.motivos.join(" ")).toContain("registrada em Dinheiro");
    // em dinheiro e longe do Pix: só aparece na lista, com o motivo
    const [m] = conc.analisar([pix("t1", "18:42", 40)], [{ ...dinheiro, momentos: [new Date("2026-11-23T15:00:00-03:00")] }], vazio, [], hoje);
    expect(m.confianca).toBeLessThanOrEqual(30);
    expect(m.candidatos[0].motivos.join(" ")).toContain("registrada em Dinheiro, 3h42 do Pix");
  });
});
