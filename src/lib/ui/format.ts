import type { Prisma } from "@prisma/client";

type Num = number | Prisma.Decimal | string | null | undefined;

// Os formatadores são criados uma vez e reaproveitados: toLocaleString com opções monta um formatador novo a cada
// chamada (20 a 35 milionésimos de segundo), e uma lista chama isso centenas de vezes. O texto que sai é o mesmo.
const fBrl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const fQtd = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 4 });
const fNum2 = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const SP = "America/Sao_Paulo";
const fDia = new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC" });
const fDataHora = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
const fDataSP = new Intl.DateTimeFormat("pt-BR", { timeZone: SP });
const fHoraSP = new Intl.DateTimeFormat("pt-BR", { timeZone: SP, hour: "2-digit", minute: "2-digit" });
// data que não existe: toLocaleString devolve "Invalid Date" e o formatador daria erro; fica como era
const comData = (f: Intl.DateTimeFormat, d: Date | string) => {
  const x = new Date(d);
  return Number.isNaN(x.getTime()) ? "Invalid Date" : f.format(x);
};

export const brl = (v: Num) => fBrl.format(Number(v ?? 0));

export const qtd = (v: Num) => fQtd.format(Number(v ?? 0));

export const data = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("pt-BR") : "—";

/**
 * Dia de uma coluna @db.Date (o Prisma devolve meia-noite UTC). Não depende do fuso do servidor: com TZ de
 * São Paulo, `data` mostraria o dia anterior (01/12 virava 30/11).
 */
export const dia = (d: Date | string | null | undefined) => (d ? comData(fDia, d) : "—");

export const dataHora = (d: Date | string | null | undefined) => (d ? comData(fDataHora, d) : "—");

/** Data de um instante (timestamp) no fuso de São Paulo. Para colunas @db.Date use `data`. */
export const dataSP = (d: Date | string | null | undefined) => (d ? comData(fDataSP, d) : "—");

export const horaSP = (d: Date | string | null | undefined) => (d ? comData(fHoraSP, d) : "");

/** Número no formato brasileiro sem o "R$" (como nas listas: 2.125,80). */
export const num2 = (v: Num) => fNum2.format(Number(v ?? 0));

/** CNPJ/CPF com pontuação. */
export const docFmt = (d: string | null | undefined) =>
  !d ? "" : d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4");
