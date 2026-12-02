import { describe, expect, it } from "vitest";
import { menuDoPapel } from "@/components/shell/menu";

const hrefsVendas = (m: ReturnType<typeof menuDoPapel>) => m.find((g) => g.rotulo === "Vendas")?.filhos?.map((f) => f.href) ?? [];

describe("menu da empresa sem venda balcão", () => {
  it("mostra Balcão e Caixas na empresa que vende no balcão", () => {
    const h = hrefsVendas(menuDoPapel("ADMIN"));
    expect(h).toContain("/vendas/balcao");
    expect(h).toContain("/vendas/caixas");
  });
  it("esconde Balcão e Caixas na empresa só de serviços", () => {
    const h = hrefsVendas(menuDoPapel("ADMIN", undefined, { balcao: false }));
    expect(h).not.toContain("/vendas/balcao");
    expect(h).not.toContain("/vendas/caixas");
    expect(h).toContain("/vendas");
  });
  it("deixa Caixas enquanto houver caixa aberto para fechar", () => {
    const h = hrefsVendas(menuDoPapel("ADMIN", undefined, { balcao: false, caixaAberto: true }));
    expect(h).not.toContain("/vendas/balcao");
    expect(h).toContain("/vendas/caixas");
  });
});
