import { describe, expect, it } from "vitest";
import { empresaDoCookie, FAIXAS_MS, novoEstado, percentil, registrar, registrarTravada, resumir, rotaDe, tipoDe } from "@/lib/desempenho/medidor";

describe("medidor de desempenho", () => {
  it("troca os códigos dos registros por :id, descarta a busca e ignora arquivos estáticos", () => {
    expect(rotaDe("/vendas/cmx9o5vbr00007d370jk387g5/editar?aba=2")).toBe("/vendas/:id/editar");
    expect(rotaDe("/os?q=fulano de tal")).toBe("/os");
    expect(rotaDe("/cobranca/os/kJ8s-Ab3_dE9fGh2IjK4lMnOpQrStUvWx")).toBe("/cobranca/os/:id");
    expect(rotaDe("/financeiro/conciliacao")).toBe("/financeiro/conciliacao");
    expect(rotaDe("/api/boletos/123/pdf")).toBe("/api/boletos/:n/pdf");
    expect(rotaDe("/")).toBe("/");
    for (const estatico of ["/_next/static/chunks/a.js", "/favicon.ico", "/marca/logo.png", "/api/saude", "/api/desempenho?zerar=1"]) expect(rotaDe(estatico)).toBeNull();
  });

  it("separa tela, navegação, ação, api e busca antecipada pelos cabeçalhos", () => {
    expect(tipoDe("GET", "/os", {})).toBe("tela");
    expect(tipoDe("GET", "/os", { rsc: "1" })).toBe("navegação");
    expect(tipoDe("GET", "/os", { rsc: "1", "next-router-prefetch": "1" })).toBe("busca antecipada");
    expect(tipoDe("POST", "/os", { "next-action": "abc" })).toBe("ação");
    expect(tipoDe("POST", "/api/inter/sincronizar", {})).toBe("api");
    expect(empresaDoCookie("a=1; mxerp_loja=emp2; b=2")).toBe("emp2");
    expect(empresaDoCookie(undefined)).toBe("");
  });

  it("soma por tela e empresa, calcula percentis e lista os pedidos lentos e as paradas do servidor", () => {
    const e = novoEstado(0);
    for (const ms of [20, 30, 40, 60, 3000]) registrar(e, { rota: "/os", empresa: "vfx", tipo: "navegação", ms, status: 200, quando: 5 });
    registrar(e, { rota: "/os", empresa: "", tipo: "navegação", ms: 15, status: 500 });
    registrarTravada(e, 40, 7);
    registrarTravada(e, 700, 8);
    const r = resumir(e, new Map([["vfx", "VFX"], ["", "MXTECH (padrão)"]]), 10, 120_000);
    expect(r).toMatchObject({ pedidos: 6, minutos: 2, maiorTravadaMs: 700, travadas: [{ quando: 8, ms: 700 }] });
    expect(r.linhas[0]).toMatchObject({ rota: "/os", empresa: "VFX", n: 5, mediaMs: 630, p50: 40, p95: 3000, maxMs: 3000, totalS: 3.2, erros: 0 });
    expect(r.linhas[1]).toMatchObject({ empresa: "MXTECH (padrão)", n: 1, erros: 1 });
    expect(r.lentos).toEqual([{ quando: 5, rota: "/os", empresa: "VFX", tipo: "navegação", ms: 3000, status: 200 }]);
    expect(percentil({ faixas: new Array(FAIXAS_MS.length + 1).fill(0), n: 0, maxMs: 0 }, 0.95)).toBe(0);
    // o percentil é o limite de cima da faixa onde ele caiu (nunca acima do pior pedido), e as faixas sobem sempre
    const f = novoEstado(0);
    for (let ms = 1; ms <= 100; ms++) registrar(f, { rota: "/x", empresa: "", tipo: "tela", ms, status: 200 });
    const [x] = resumir(f).linhas;
    expect([x.p50, x.p95, x.maxMs]).toEqual([50, 100, 100]);
    registrar(f, { rota: "/y", empresa: "", tipo: "tela", ms: 99_000, status: 200 });
    expect(resumir(f).linhas[0]).toMatchObject({ rota: "/y", p50: 99_000, p95: 99_000 });
    expect(FAIXAS_MS.every((v, i) => i === 0 || v > FAIXAS_MS[i - 1])).toBe(true);
  });

  it("endereços demais não fazem a memória crescer: o resto vai para uma linha só", () => {
    const e = novoEstado(0);
    for (let i = 0; i < 700; i++) registrar(e, { rota: `/x${i}`, empresa: "", tipo: "tela", ms: 1, status: 200 });
    expect(e.linhas.size).toBe(601);
    expect(e.linhas.get("tela||(outras)")?.n).toBe(100);
  });
});
