import { describe, expect, it } from "vitest";
import { resumirFinanceiro } from "@/lib/financeiro/situacaoDocumento";

const hoje = new Date("2026-11-29T00:00:00Z");
const d = (s: string) => new Date(`${s}T00:00:00Z`);
const b = (situacao: string, min = 0) => ({ situacao, erro: null, createdAt: new Date(Date.UTC(2026, 10, 1, 0, min)) });

describe("situação financeira da venda/OS", () => {
  it("sem conta a receber não mostra nada", () => expect(resumirFinanceiro([], hoje)).toBeNull());
  it("tudo recebido é pago", () => expect(resumirFinanceiro([{ pagoEm: d("2026-11-20"), vencimento: d("2026-11-20"), boletos: [] }], hoje)?.chave).toBe("pago"));
  it("parcela vencida é atrasado, com as pagas no parcial", () => {
    const s = resumirFinanceiro([{ pagoEm: d("2026-10-10"), vencimento: d("2026-10-10"), boletos: [] }, { pagoEm: null, vencimento: d("2026-11-10"), boletos: [b("ATRASADO")] }], hoje);
    expect(s?.chave).toBe("atrasado");
    expect(s?.parcial).toBe("1/2 pagas");
  });
  it("boleto ainda no Inter é em processamento", () => expect(resumirFinanceiro([{ pagoEm: null, vencimento: d("2026-12-10"), boletos: [b("EM_PROCESSAMENTO")] }], hoje)?.chave).toBe("processando"));
  it("boleto registrado é emitido; vale o mais novo não cancelado", () => {
    expect(resumirFinanceiro([{ pagoEm: null, vencimento: d("2026-12-10"), boletos: [b("ERRO", 1), b("A_RECEBER", 2), b("CANCELADO", 3)] }], hoje)?.chave).toBe("emitido");
  });
  it("falha no boleto aparece", () => expect(resumirFinanceiro([{ pagoEm: null, vencimento: d("2026-12-10"), boletos: [b("FALHA_EMISSAO")] }], hoje)?.chave).toBe("falha"));
  it("sem boleto fica em aberto", () => expect(resumirFinanceiro([{ pagoEm: null, vencimento: d("2026-12-10"), boletos: [] }], hoje)?.chave).toBe("aberto"));
});

describe("vencimentos da venda/OS", () => {
  it("lista as parcelas em ordem, marcando paga e vencida", () => {
    const s = resumirFinanceiro([
      { pagoEm: null, vencimento: d("2026-12-20"), boletos: [] },
      { pagoEm: d("2026-10-10"), vencimento: d("2026-10-10"), boletos: [] },
      { pagoEm: null, vencimento: d("2026-11-10"), boletos: [] },
    ], hoje);
    expect(s?.parcelas.map((p) => [p.vencimento.toISOString().slice(0, 10), p.pago, p.vencida])).toEqual([
      ["2026-10-10", true, false], ["2026-11-10", false, true], ["2026-12-20", false, false],
    ]);
  });
});
