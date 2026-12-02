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

  it("fora da tolerância, valor diferente, forma não Pix ou conta sem venda e sem forma continua sem sugestão", () => {
    for (const v of [{ ...venda("a", null, 40), momentos: [new Date("2026-11-22T23:00:00-03:00")] }, venda("b", "18:40", 41), venda("c", "18:40", 40, false), venda("d", null, 40, null)]) {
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

  it("venda lançada longe do Pix, mas única do mesmo valor no dia: sugere (vendas 9244/9245, 26/11)", () => {
    const [l] = conc.analisar([pix("t1", "11:12", 20)], [{ ...venda("9245", "13:05", 20), jaRecebido: true }, { ...venda("9244", "13:00", 10), jaRecebido: true }], vazio, [], hoje);
    expect(l.lancamentoId).toBe("9245");
    expect(l.confianca).toBeGreaterThanOrEqual(80); // na forma Pix: sugestão forte (regra do Luiz, 02/12)
    expect(l.motivos.join(" ")).toContain("venda no Pix no mesmo dia às 13:05 (Pix às 11:12, 1h53)");
    // sem forma de pagamento: confiança média
    const [s] = conc.analisar([pix("t1", "11:12", 20)], [venda("9245", "13:05", 20, null)], vazio, [], hoje);
    expect(s.confianca).toBeGreaterThanOrEqual(60);
    expect(s.confianca).toBeLessThan(80);
    expect(s.motivos.join(" ")).toContain("venda no mesmo dia às 13:05 (Pix às 11:12, 1h53)");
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

  it("venda do Gestão Click no Pix, mesmo valor e mesmo dia: sugestão forte (vendas 8689 e 8644, 02/12)", () => {
    // venda 8689: cadastrada no GC às 16:20, Pix de R$ 109 às 16:27; outro cliente pagando (Thauany)
    const p = { ...pix("t1", "16:27", 109), descricao: "Pix recebido - Thauany Cardoso Almeida - Thauany Cardoso Almeida" };
    const [a] = conc.analisar([p], [venda("8689", "16:20", 109), venda("8207", null, 109)], vazio, [], hoje);
    expect(a.acao).toBe("BAIXAR");
    expect(a.lancamentoId).toBe("8689");
    expect(a.confianca).toBeGreaterThanOrEqual(90);
    // venda do GC só com a data (meio-dia) e Pix às 11:05 no mesmo dia
    const [b] = conc.analisar([pix("t1", "11:05", 29)], [venda("8644", "12:00", 29)], vazio, [], hoje);
    expect(b.lancamentoId).toBe("8644");
    expect(b.confianca).toBeGreaterThanOrEqual(80);
    // conta no Pix sem venda ligada, vencendo no dia do Pix
    const [c] = conc.analisar([pix("t1", "11:05", 29)], [venda("x", null, 29)], vazio, [], hoje);
    expect(c.lancamentoId).toBe("x");
    expect(c.confianca).toBeGreaterThanOrEqual(80);
    expect(c.motivos.join(" ")).toContain("conta no Pix com vencimento no dia do Pix");
  });

  it("duas vendas do mesmo valor no dia: a única no Pix ganha; duas no Pix ficam para escolha manual", () => {
    const [a] = conc.analisar([pix("t1", "11:12", 20)], [venda("pix", "15:00", 20), venda("cartao", "11:00", 20, false)], vazio, [], hoje);
    expect(a.lancamentoId).toBe("pix");
    expect(a.confianca).toBeGreaterThanOrEqual(80);
    const [b] = conc.analisar([pix("t1", "11:12", 20)], [venda("a", "13:05", 20), venda("b", "16:00", 20)], vazio, [], hoje);
    expect(b.confianca).toBeLessThan(60);
    // dois Pix e duas vendas no Pix no horário de cada um: cada Pix com a sua
    const [c, d] = conc.analisar([pix("t1", "10:00", 20), pix("t2", "15:00", 20)], [venda("manha", "09:55", 20), venda("tarde", "14:58", 20)], vazio, [], hoje);
    expect([c.lancamentoId, d.lancamentoId]).toEqual(["manha", "tarde"]);
  });
});
