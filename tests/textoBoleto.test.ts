import { describe, expect, it } from "vitest";
import { pagadorInter, textoBoleto } from "@/lib/financeiro/boletos";

describe("texto do boleto só em ASCII", () => {
  it("troca nº, travessão e acentos", () => {
    expect(textoBoleto("OS de nº 7110 – peças", 78)).toBe("OS de no 7110 - pecas");
    expect(textoBoleto("FLY COMÉRCIO DE VEÍCULOS E PEÇAS LTDA", 100)).toBe("FLY COMERCIO DE VEICULOS E PECAS LTDA");
    expect(textoBoleto("“Aspas” ‘simples’ 1ª", 50)).toBe(`"Aspas" 'simples' 1a`);
    expect(textoBoleto("  ", 10)).toBe("");
  });
  it("pagador sai limpo e com um e-mail só", () => {
    const p = pagadorInter({
      nome: "FLY COMÉRCIO DE VEÍCULOS E PEÇAS LTDA", documento: "05.505.605/0001-58", tipoPessoa: "JURIDICA", email: "fin@fly.com.br; outro@fly.com.br",
      telefone: "(16) 3412-1212", celular: null, logradouro: "AV GETÚLIO VARGAS", numero: "2655", complemento: null, bairro: "RECREIO SÃO JUDAS TADEU",
      cidade: "São Carlos", uf: "sp", cep: "13571-271",
    });
    expect(p).toMatchObject({ nome: "FLY COMERCIO DE VEICULOS E PECAS LTDA", endereco: "AV GETULIO VARGAS", bairro: "RECREIO SAO JUDAS TADEU", cidade: "Sao Carlos", uf: "SP", cep: "13571271", email: "fin@fly.com.br", ddd: "16", telefone: "34121212" });
  });
});
