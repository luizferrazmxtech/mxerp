import { describe, expect, it } from "vitest";
import { acelerarFormatacao } from "@/lib/desempenho/formatadores";

/**
 * O reaproveitamento dos formatadores (src/lib/desempenho/formatadores.ts) não pode mudar um caractere do que
 * toLocaleString / toLocaleDateString / toLocaleTimeString devolvem. Compara o original com o acelerado em todas
 * as combinações de opções usadas no sistema e em alguns casos de borda.
 */
const original = {
  s: Date.prototype.toLocaleString, d: Date.prototype.toLocaleDateString, t: Date.prototype.toLocaleTimeString, n: Number.prototype.toLocaleString,
};
acelerarFormatacao();

const SP = "America/Sao_Paulo";
const DATAS = [new Date("2026-12-05T02:30:00Z"), new Date("2026-01-01T00:00:00Z"), new Date("2025-02-28T23:59:59.999Z"), new Date("2018-11-04T03:00:00Z"), new Date(0), new Date(NaN)];
const OPCOES_DATA: Intl.DateTimeFormatOptions[] = [
  {}, { timeZone: "UTC" }, { timeZone: SP }, { timeZone: SP, dateStyle: "short", timeStyle: "short" }, { dateStyle: "short", timeStyle: "short" },
  { day: "numeric", month: "long", year: "numeric", timeZone: SP }, { month: "long", year: "numeric" }, { month: "long", year: "numeric", timeZone: "UTC" },
  { day: "2-digit", month: "2-digit", timeZone: "UTC" }, { timeZone: SP, hour: "2-digit", minute: "2-digit" }, { hour: "2-digit", minute: "2-digit" },
  { timeZone: SP, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }, { timeZone: SP, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" },
  { timeZone: SP, weekday: "short" }, { timeZone: SP, day: "2-digit", month: "short", year: "numeric" }, { timeZone: SP, day: "2-digit", month: "short" },
  { timeZone: SP, weekday: "long", day: "numeric", month: "long", year: "numeric" }, { weekday: "long" }, { hour12: false, timeZone: SP }, { timeZoneName: "short", timeZone: SP },
  { dateStyle: "full" }, { timeStyle: "medium", timeZone: SP }, { second: "2-digit" }, { year: "2-digit" },
];
const NUMEROS = [0, -0, 1, -1, 0.005, 1234.5, 1234567.891, -98765.4321, 1e21, NaN, Infinity];
const OPCOES_NUMERO: Intl.NumberFormatOptions[] = [
  {}, { style: "currency", currency: "BRL" }, { maximumFractionDigits: 4 }, { minimumFractionDigits: 2, maximumFractionDigits: 2 }, { maximumFractionDigits: 1 },
  { minimumFractionDigits: 2, maximumFractionDigits: 4 }, { maximumFractionDigits: 3 }, { style: "currency", currency: "BRL", minimumFractionDigits: 2, maximumFractionDigits: 4 },
  { minimumFractionDigits: 1, maximumFractionDigits: 1 }, { minimumFractionDigits: 2 }, { maximumFractionDigits: 0 }, { style: "percent", maximumFractionDigits: 1 },
];
/** O que a função devolve, ou o nome do erro que ela dá (tem de dar o mesmo erro). */
const ou = (f: () => string) => { try { return f(); } catch (e) { return `ERRO ${(e as Error).name}`; } };

describe("formatadores reaproveitados", () => {
  it("datas: mesmo texto do JavaScript em toLocaleString, toLocaleDateString e toLocaleTimeString", () => {
    let n = 0;
    for (const loc of ["pt-BR", "en-CA"]) for (const op of OPCOES_DATA) for (const d of DATAS) {
      // duas vezes: a primeira monta o formatador, a segunda usa o guardado
      for (let vez = 0; vez < 2; vez++) {
        expect(ou(() => d.toLocaleString(loc, op)), `toLocaleString ${loc} ${JSON.stringify(op)}`).toBe(ou(() => original.s.call(d, loc, op)));
        expect(ou(() => d.toLocaleDateString(loc, op)), `toLocaleDateString ${loc} ${JSON.stringify(op)}`).toBe(ou(() => original.d.call(d, loc, op)));
        expect(ou(() => d.toLocaleTimeString(loc, op)), `toLocaleTimeString ${loc} ${JSON.stringify(op)}`).toBe(ou(() => original.t.call(d, loc, op)));
        n++;
      }
    }
    expect(n).toBeGreaterThan(500);
  });

  it("números: mesmo texto do JavaScript", () => {
    for (const op of OPCOES_NUMERO) for (const v of NUMEROS) for (let vez = 0; vez < 2; vez++)
      expect(v.toLocaleString("pt-BR", op), `${v} ${JSON.stringify(op)}`).toBe(original.n.call(v, "pt-BR", op));
  });

  it("sem opções, sem idioma ou com opções fora do comum continua pelo caminho original", () => {
    const d = new Date("2026-12-05T15:00:00Z");
    expect(d.toLocaleDateString("pt-BR")).toBe(original.d.call(d, "pt-BR"));
    expect(d.toLocaleString()).toBe(original.s.call(d));
    expect(d.toLocaleString(["pt-BR", "en"], { timeZone: "UTC" })).toBe(original.s.call(d, ["pt-BR", "en"], { timeZone: "UTC" }));
    expect((1234.5).toLocaleString("pt-BR")).toBe(original.n.call(1234.5, "pt-BR"));
    expect(() => d.toLocaleString("pt-BR", { timeZone: "Marte/Olimpo" })).toThrow(RangeError);
    expect(() => (1).toLocaleString("pt-BR", { style: "currency" })).toThrow(TypeError);
  });

  it("é mais rápido que montar o formatador a cada chamada", () => {
    const d = new Date("2026-12-05T15:00:00Z"), op = { timeZone: SP, dateStyle: "short", timeStyle: "short" } as const;
    const medir = (f: () => unknown) => { const t = performance.now(); for (let i = 0; i < 3000; i++) f(); return performance.now() - t; };
    const antes = medir(() => original.s.call(d, "pt-BR", op)), depois = medir(() => d.toLocaleString("pt-BR", op));
    expect(depois).toBeLessThan(antes / 2);
  });
});
