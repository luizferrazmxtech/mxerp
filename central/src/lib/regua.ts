import { diasEntre, somarDias } from "./datas";

/**
 * Régua de cobrança: o que o cliente vê no sistema dele conforme a mensalidade em aberto.
 * - diasAvisoAntes: faixa "vence em…" quantos dias antes do vencimento (0 = não mostra).
 * - diasAviso: faixa de atraso a partir de quantos dias de atraso.
 * - diasLeitura: passou desse número de dias do vencimento sem pagar, fica só para consulta (0 = não usa).
 * - diasBloqueio: passou desse número de dias do vencimento sem pagar, o sistema trava (ex.: 5 → vence dia 10,
 *   paga até o dia 15, trava no dia 16).
 * - diasAntecedencia: a mensalidade é gerada quantos dias antes do vencimento.
 */
export type Regua = { diasAvisoAntes: number; diasAviso: number; diasLeitura: number; diasBloqueio: number; diasAntecedencia: number };
export const REGUA_PADRAO: Regua = { diasAvisoAntes: 3, diasAviso: 1, diasLeitura: 0, diasBloqueio: 5, diasAntecedencia: 10 };

/**
 * Régua salva antes de 06/12/2026. Até então a régua padrão era aviso com 5, só leitura com 10 e bloqueio com 30
 * dias de atraso (contando "a partir de"). Quem nunca mexeu nela passa para a padrão nova; quem mudou continua com
 * os números que escolheu (só leitura e bloqueio passam a valer um dia depois, "passou de N dias").
 */
export function normalizarRegua(salva: Partial<Regua>): Regua {
  const r = { ...REGUA_PADRAO, ...salva };
  if (salva.diasAvisoAntes === undefined && salva.diasAviso === 5 && salva.diasLeitura === 10 && salva.diasBloqueio === 30) {
    return { ...REGUA_PADRAO, diasAntecedencia: r.diasAntecedencia };
  }
  return r;
}

export type SituacaoLicenca = "EM_DIA" | "AVISO" | "SO_LEITURA" | "BLOQUEADO";
export const ROTULO_LICENCA: Record<SituacaoLicenca, string> = {
  EM_DIA: "Em dia", AVISO: "Aviso de atraso", SO_LEITURA: "Só leitura", BLOQUEADO: "Bloqueado",
};

const leituraLigada = (r: Regua) => r.diasLeitura > 0 && r.diasLeitura < r.diasBloqueio;

/** Último dia para pagar antes da próxima etapa (só consulta, se estiver ligada, ou a trava). */
export function pagarAte(vencimento: Date, r: Regua = REGUA_PADRAO): { data: Date; etapa: "SO_LEITURA" | "BLOQUEADO" } {
  return leituraLigada(r) ? { data: somarDias(vencimento, r.diasLeitura), etapa: "SO_LEITURA" } : { data: somarDias(vencimento, r.diasBloqueio), etapa: "BLOQUEADO" };
}

/** Primeiro dia com o sistema travado. */
export const dataTrava = (vencimento: Date, r: Regua = REGUA_PADRAO) => somarDias(vencimento, r.diasBloqueio + 1);

/**
 * Situação da licença pelo atraso da fatura em aberto mais antiga.
 * Liberação manual (promessa de pagamento) segura em no máximo "aviso" até a data combinada.
 * Cliente suspenso/cancelado fica bloqueado.
 */
export function situacaoLicenca(
  c: { situacao: string; liberadoAte: Date | null },
  abertas: { vencimento: Date }[],
  hoje: Date,
  r: Regua = REGUA_PADRAO,
): { situacao: SituacaoLicenca; diasAtraso: number } {
  const venc = abertas.map((f) => f.vencimento.getTime()).sort((a, b) => a - b)[0];
  const diasAtraso = venc !== undefined ? Math.max(0, diasEntre(new Date(venc), hoje)) : 0;
  if (c.situacao === "SUSPENSO" || c.situacao === "CANCELADO") return { situacao: "BLOQUEADO", diasAtraso };
  let s: SituacaoLicenca = "EM_DIA";
  if (diasAtraso > r.diasBloqueio) s = "BLOQUEADO";
  else if (leituraLigada(r) && diasAtraso > r.diasLeitura) s = "SO_LEITURA";
  else if (diasAtraso > 0 && diasAtraso >= Math.max(1, r.diasAviso)) s = "AVISO";
  if (s !== "EM_DIA" && c.liberadoAte && c.liberadoAte >= hoje) s = "AVISO";
  return { situacao: s, diasAtraso };
}
