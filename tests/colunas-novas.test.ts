import { describe, expect, it } from "vitest";
import { colunasVisiveis } from "@/lib/ui/colunas";

const todas = ["numero", "cliente", "data", "vencimento", "situacao"].map((chave) => ({ chave }));
const pref = (cols: string[]) => ({ colunas: { "/vendas": cols } });

describe("coluna nova nas listas", () => {
  it("sem escolha salva usa o padrão", () => expect(colunasVisiveis(null, "/vendas", todas, ["numero"], ["vencimento"])).toEqual(["numero"]));
  it("escolha antiga ganha a coluna nova no lugar certo", () =>
    expect(colunasVisiveis(pref(["numero", "data", "situacao"]), "/vendas", todas, ["numero"], ["vencimento"])).toEqual(["numero", "data", "vencimento", "situacao"]));
  it("coluna desmarcada não volta", () =>
    expect(colunasVisiveis(pref(["numero", "data", "-vencimento", "-cliente"]), "/vendas", todas, ["numero"], ["vencimento"])).toEqual(["numero", "data"]));
});
