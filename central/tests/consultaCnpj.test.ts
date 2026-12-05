import { describe, expect, it } from "vitest";
import { buscarCnpj, dominioBase } from "@/lib/consultaCnpj";
import { erroDocumento, mascaraDocumento, sugerirSlug } from "@/lib/documentos";

const resp = (status: number, corpo: unknown) => new Response(JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });

describe("busca por CNPJ da Central", () => {
  it("preenche pela BrasilAPI e pega a IE ativa do CNPJ.ws", async () => {
    const chamadas: string[] = [];
    const f = (async (url: string) => {
      chamadas.push(url);
      if (url.includes("brasilapi")) return resp(200, { razao_social: "POLI MODAS LTDA", nome_fantasia: "POLI MODAS", descricao_situacao_cadastral: "ATIVA", email: "X@Y.COM", ddd_telefone_1: "8532221111", cep: "60000000", descricao_tipo_de_logradouro: "RUA", logradouro: "DAS FLORES", numero: "10", complemento: "", bairro: "CENTRO", municipio: "FORTALEZA", uf: "ce" });
      return resp(200, { razao_social: "POLI MODAS LTDA", estabelecimento: { inscricoes_estaduais: [{ inscricao_estadual: "06.123.456-7", ativo: false, estado: { sigla: "CE" } }, { inscricao_estadual: "069999999", ativo: true, estado: { sigla: "CE" } }] } });
    }) as unknown as typeof fetch;
    const d = await buscarCnpj("36.130.603/0001-55", { fetch: f });
    expect(d).toMatchObject({ razaoSocial: "POLI MODAS LTDA", nomeFantasia: "POLI MODAS", email: "x@y.com", telefone: "(85) 3222-1111", cep: "60000-000", logradouro: "RUA DAS FLORES", uf: "CE", inscricaoEstadual: "069999999", fonte: "BrasilAPI" });
    expect(chamadas).toHaveLength(2);
  });

  it("cai para o CNPJ.ws quando a BrasilAPI falha e recusa CNPJ inválido", async () => {
    const f = (async (url: string) => url.includes("brasilapi") ? resp(500, {}) : resp(200, { razao_social: "VFX", estabelecimento: { cidade: { nome: "Fortaleza" }, estado: { sigla: "CE" }, inscricoes_estaduais: [] } })) as unknown as typeof fetch;
    expect((await buscarCnpj("36130603000155", { fetch: f })).fonte).toBe("CNPJ.ws");
    await expect(buscarCnpj("11111111111111", { fetch: f })).rejects.toThrow("CNPJ inválido");
  });

  it("documento, slug e domínio base", () => {
    expect(mascaraDocumento("36130603000155")).toBe("36.130.603/0001-55");
    expect(mascaraDocumento("12345678909")).toBe("123.456.789-09");
    expect(erroDocumento("12345678909")).toBeNull();
    expect(erroDocumento("36130603000154")).toMatch(/CNPJ inválido/);
    expect(sugerirSlug("Poli Modas Ltda.")).toBe("polimodas");
    expect(sugerirSlug("Óticas São João & Cia")).toBe("oticassaojoao");
    expect(dominioBase("https://central.mxtech.inf.br", "")).toBe("mxtech.inf.br");
    expect(dominioBase("", "erp.mxtech.inf.br")).toBe("mxtech.inf.br");
    expect(dominioBase("", "")).toBe("mxtech.inf.br");
  });
});
