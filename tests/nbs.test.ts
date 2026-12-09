import { describe, expect, it } from "vitest";
import { fmtNbs, nbsValida, sugerirNbs, tributacaoIbsCbs } from "@/lib/fiscal/nbs";
import { enviaIbsCbs, lerConfigNfse } from "@/lib/fiscal/configNfse";

describe("NBS dos serviços", () => {
  it("formata e valida", () => {
    expect(fmtNbs("120012000")).toBe("1.2001.20.00");
    expect(nbsValida("1.2001.20.00")).toBe(true);
    expect(nbsValida("12001200")).toBe(false);
    expect(nbsValida("")).toBe(false);
  });

  it("sugere pelo código de tributação nacional e pelo nome do serviço", () => {
    expect(sugerirNbs("14.01.01", "Manutenção em computadores mensal")[0].nbs).toBe("120012000");
    expect(sugerirNbs("140601", "Instalação de câmeras CFTV")[0].nbs).toBe("101061300");
    expect(sugerirNbs("010701", "Suporte técnico remoto")[0]).toMatchObject({ nbs: "115013000", cClassTrib: "000001" });
  });

  it("código fora da tabela usa as NBS já cadastradas em serviços com o mesmo código", () => {
    expect(sugerirNbs("170101", "Consultoria", { "117011000": 3 })[0]).toMatchObject({ nbs: "117011000", usadaEm: 3 });
    expect(sugerirNbs("170101", "Consultoria")).toEqual([]);
  });

  it("IBS/CBS: serviço > Anexo VIII > padrão da empresa > 000001", () => {
    expect(tributacaoIbsCbs({ cTribNac: "140101", nbs: "120012000" })).toMatchObject({ cIndOp: "050101", cst: "000", cClassTrib: "000001", origem: "Anexo VIII" });
    expect(tributacaoIbsCbs({ cTribNac: "140101", nbs: "120012000", local: "cliente" }).cIndOp).toBe("050102");
    expect(tributacaoIbsCbs({ cTribNac: "140101", nbs: "120018300" })).toMatchObject({ cst: "200", cClassTrib: "200044" });
    expect(tributacaoIbsCbs({ cTribNac: "010701", nbs: "115080000" }).cIndOp).toBe("100301");
    expect(tributacaoIbsCbs({ cTribNac: "170101", nbs: "117011000", padrao: { cIndOp: "100301", cClassTrib: "410999" } })).toMatchObject({ cIndOp: "100301", cst: "410", cClassTrib: "410999", origem: "empresa" });
    expect(tributacaoIbsCbs({ cTribNac: "140101", nbs: "120012000", servico: { cIndOp: "050102", cClassTrib: "011001" } })).toMatchObject({ cIndOp: "050102", cst: "011", origem: "serviço" });
  });

  it("modo automático manda o IBS/CBS a partir da competência 01/01/2027", () => {
    expect(enviaIbsCbs({ ibsCbs: "auto" }, new Date("2026-12-31T15:00:00Z"))).toBe(false);
    expect(enviaIbsCbs({ ibsCbs: "auto" }, new Date("2027-01-01T03:00:00Z"))).toBe(true);
    expect(enviaIbsCbs({ ibsCbs: "sempre" }, new Date("2026-12-09T12:00:00Z"))).toBe(true);
    expect(enviaIbsCbs({ ibsCbs: "nunca" }, new Date("2027-06-01T12:00:00Z"))).toBe(false);
    expect(lerConfigNfse({}).ibsCbs).toBe("auto");
  });
});
