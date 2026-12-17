import { describe, expect, it } from "vitest";
import { aVistaNoPdv } from "@/lib/itens/precoForma";
import { descontoEmReais, trocarTipoDesconto } from "@/lib/pdv/desconto";

describe("PDV: tabela à vista × parcelado escolhida pelo operador", () => {
  it("parcelado vale mesmo pagando em Pix ou dinheiro", () => {
    expect(aVistaNoPdv("PARCELADO", true)).toBe(false);
    expect(aVistaNoPdv("PARCELADO", null)).toBe(false);
  });
  it("à vista vale com forma à vista ou sem forma, e volta ao parcelado com cartão de crédito", () => {
    expect(aVistaNoPdv("AVISTA", true)).toBe(true);
    expect(aVistaNoPdv("AVISTA", null)).toBe(true);
    expect(aVistaNoPdv("AVISTA", false)).toBe(false);
  });
});

describe("PDV: desconto em % ou R$", () => {
  it("calcula em % (padrão) e em R$", () => {
    expect(descontoEmReais(170, 10, "PCT")).toBe(17);
    expect(descontoEmReais(99.9, 3, "PCT")).toBe(3);
    expect(descontoEmReais(170, 20, "RS")).toBe(20);
  });
  it("não passa do subtotal nem fica negativo", () => {
    expect(descontoEmReais(170, 150, "PCT")).toBe(170);
    expect(descontoEmReais(170, 500, "RS")).toBe(170);
    expect(descontoEmReais(170, -5, "RS")).toBe(0);
    expect(descontoEmReais(0, 10, "PCT")).toBe(0);
  });
  it("trocar % ↔ R$ mantém o mesmo desconto", () => {
    expect(trocarTipoDesconto(170, 10, "PCT")).toBe(17);
    expect(trocarTipoDesconto(170, 17, "RS")).toBe(10);
    expect(trocarTipoDesconto(170, 0, "PCT")).toBe(0);
  });
});
