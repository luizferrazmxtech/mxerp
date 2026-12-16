import { describe, expect, it } from "vitest";
import { ajustarPrecos, precoPelaForma, tabelaDoItem, tabelasPorForma, valeAVista } from "@/lib/itens/precoForma";

const T = { avista: "tv_av", parcelado: "tv_pa" };
const fmt = (v: number) => v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const valores = [{ tipoValorId: "tv_av", valor: 100 }, { tipoValorId: "tv_pa", valor: 115 }, { tipoValorId: "tv_atacado", valor: 90 }];

describe("preço à vista × parcelado pela forma de pagamento", () => {
  it("só vale à vista quando todas as formas escolhidas aceitam", () => {
    const pix = { precoAVista: true }, dinheiro = { precoAVista: true }, credito = { precoAVista: false };
    expect(valeAVista([pix, dinheiro])).toBe(true);
    expect(valeAVista([pix, credito])).toBe(false);
    expect(valeAVista([{}])).toBe(false);
    // sem forma escolhida ainda (ou forma que não existe mais): não decide nada
    expect(valeAVista([])).toBeNull();
    expect(valeAVista([undefined])).toBeNull();
  });

  it("acha as duas tabelas: loja só com tabela à vista usa a padrão como parcelada, e o contrário", () => {
    expect(tabelasPorForma({ avista: "a", parcelado: "p" }, "x")).toEqual({ avista: "a", parcelado: "p" });
    expect(tabelasPorForma({ avista: "a", parcelado: null }, "x")).toEqual({ avista: "a", parcelado: "x" });
    expect(tabelasPorForma({ avista: null, parcelado: "p" }, "x")).toEqual({ avista: "x", parcelado: "p" });
    // sem tabela marcada, ou a única marcada é a própria padrão: a regra não existe
    expect(tabelasPorForma({ avista: null, parcelado: null }, "x")).toBeNull();
    expect(tabelasPorForma({ avista: "x", parcelado: null }, "x")).toBeNull();
  });

  it("item novo entra na tabela da forma; tabela comum (atacado) não muda", () => {
    expect(tabelaDoItem("tv_av", T, false)).toBe("tv_pa");
    expect(tabelaDoItem("tv_pa", T, true)).toBe("tv_av");
    expect(tabelaDoItem("tv_av", T, null)).toBe("tv_av");
    expect(tabelaDoItem("tv_atacado", T, false)).toBe("tv_atacado");
    expect(tabelaDoItem("tv_av", null, false)).toBe("tv_av");
  });

  it("com cartão de crédito os itens à vista passam para a tabela parcelada, e voltam com Pix", () => {
    const linhas = [
      { tipoValorId: "tv_av", valorUnit: "100,00", valores },
      { tipoValorId: "tv_atacado", valorUnit: "90,00", valores },
    ];
    const ida = ajustarPrecos(linhas, T, false, fmt);
    expect(ida).toMatchObject({ trocados: 1, semPreco: 0, manuais: 0 });
    expect(ida.linhas[0]).toMatchObject({ tipoValorId: "tv_pa", valorUnit: "115,00" });
    expect(ida.linhas[1]).toBe(linhas[1]);
    const volta = ajustarPrecos(ida.linhas, T, true, fmt);
    expect(volta.linhas[0]).toMatchObject({ tipoValorId: "tv_av", valorUnit: "100,00" });
  });

  it("não mexe em valor digitado à mão, item avulso, item sem valor parcelado nem quando não há forma", () => {
    const manual = { tipoValorId: "tv_av", valorUnit: "95,00", valores };
    const avulso = { tipoValorId: "tv_av", valorUnit: "100,00", avulso: true };
    const semParcelado = { tipoValorId: "tv_av", valorUnit: "1.250,00", valores: [{ tipoValorId: "tv_av", valor: 1250 }, { tipoValorId: "tv_pa", valor: 0 }] };
    const r = ajustarPrecos([manual, avulso, semParcelado], T, false, fmt);
    expect(r).toMatchObject({ trocados: 0, semPreco: 1, manuais: 1 });
    expect(r.linhas).toEqual([manual, avulso, semParcelado]);
    expect(ajustarPrecos([{ tipoValorId: "tv_av", valorUnit: "100,00", valores }], T, null, fmt).trocados).toBe(0);
    expect(ajustarPrecos([{ tipoValorId: "tv_av", valorUnit: "100,00", valores }], null, false, fmt).trocados).toBe(0);
  });

  it("PDV: preço parcelado só quando há forma sem preço à vista e o produto tem esse preço", () => {
    expect(precoPelaForma({ avista: 100, parcelado: 115 }, true)).toBe(100);
    expect(precoPelaForma({ avista: 100, parcelado: 115 }, null)).toBe(100);
    expect(precoPelaForma({ avista: 100, parcelado: 115 }, false)).toBe(115);
    expect(precoPelaForma({ avista: 100, parcelado: null }, false)).toBe(100);
  });
});
