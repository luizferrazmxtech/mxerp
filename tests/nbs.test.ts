import { describe, expect, it } from "vitest";
import { fmtNbs, nbsValida, sugerirNbs } from "@/lib/fiscal/nbs";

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
});
