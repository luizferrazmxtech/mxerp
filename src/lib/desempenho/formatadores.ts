/**
 * Datas e números por extenso mais rápidos no servidor, sem mudar o texto que sai.
 *
 * `x.toLocaleString("pt-BR", { ... })` (e toLocaleDateString / toLocaleTimeString) monta um formatador novo a cada
 * chamada quando recebe opções: 30 a 40 milionésimos de segundo cada. O sistema chama isso em mais de 200 lugares,
 * várias vezes por linha de lista, relatório e planilha: uma exportação de 32 mil vendas gastava 2,5 s só nisso, com
 * o servidor inteiro parado esperando. Aqui o formatador de cada combinação de opções é montado uma vez e
 * reaproveitado (o mesmo que src/lib/ui/format.ts já fazia à mão para brl, qtd e dia), e isso passa a valer para
 * todo o código, inclusive o que ainda vai ser escrito.
 *
 * O resultado é o mesmo do JavaScript por definição: a norma (ECMA-402) descreve toLocaleString como "monte um
 * Intl.DateTimeFormat com estas opções e formate". tests/formatadores.test.ts compara as duas formas em todas as
 * combinações usadas no sistema. Qualquer caso fora do comum (sem opções, opções que não sejam um objeto simples,
 * erro ao montar) cai no caminho original.
 */

type Exige = "qualquer" | "data" | "hora";

const CAMPOS_DATA = ["weekday", "year", "month", "day"] as const;
const CAMPOS_HORA = ["dayPeriod", "hour", "minute", "second", "fractionalSecondDigits"] as const;
const LIMITE = 500; // combinações guardadas; opções montadas na hora (casas decimais variáveis) não crescem sem fim

/**
 * As opções como o JavaScript as completa em cada método: sem nenhum campo de data/hora pedido, toLocaleString põe
 * data e hora, toLocaleDateString só a data e toLocaleTimeString só a hora (ToDateTimeOptions da ECMA-402).
 */
function completar(op: Intl.DateTimeFormatOptions, exige: Exige): Intl.DateTimeFormatOptions {
  const o = op as Record<string, unknown>;
  const tem = (campos: readonly string[]) => campos.some((c) => o[c] !== undefined);
  let faltam = true;
  if ((exige === "data" || exige === "qualquer") && tem(CAMPOS_DATA)) faltam = false;
  if ((exige === "hora" || exige === "qualquer") && tem(CAMPOS_HORA)) faltam = false;
  if (o.dateStyle !== undefined || o.timeStyle !== undefined) faltam = false;
  if (!faltam) return op;
  const r: Intl.DateTimeFormatOptions = { ...op };
  if (exige !== "hora") { r.year = "numeric"; r.month = "numeric"; r.day = "numeric"; }
  if (exige !== "data") { r.hour = "numeric"; r.minute = "numeric"; r.second = "numeric"; }
  return r;
}

const simples = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && Object.getPrototypeOf(v) === Object.prototype;

let ligado = false;

/** Liga o reaproveitamento (uma vez, quando o servidor sobe). */
export function acelerarFormatacao() {
  if (ligado) return;
  ligado = true;
  const datas = new Map<string, Intl.DateTimeFormat>();
  const numeros = new Map<string, Intl.NumberFormat>();

  const deData = (metodo: "toLocaleString" | "toLocaleDateString" | "toLocaleTimeString", exige: Exige) => {
    const original = Date.prototype[metodo];
    Date.prototype[metodo] = function (this: Date, locales?: unknown, options?: unknown): string {
      if (typeof locales !== "string" || !simples(options)) return original.call(this, locales as string, options as Intl.DateTimeFormatOptions);
      // o estilo pronto (dateStyle/timeStyle) do "outro lado" é erro no JavaScript: deixa o original reclamar
      if ((exige === "data" && options.timeStyle !== undefined) || (exige === "hora" && options.dateStyle !== undefined)) return original.call(this, locales, options);
      if (Number.isNaN(this.getTime())) return "Invalid Date";
      let chave: string;
      try { chave = `${metodo}|${locales}|${JSON.stringify(options)}`; } catch { return original.call(this, locales, options); }
      let f = datas.get(chave);
      if (!f) {
        try { f = new Intl.DateTimeFormat(locales, completar(options as Intl.DateTimeFormatOptions, exige)); } catch { return original.call(this, locales, options); }
        if (datas.size >= LIMITE) datas.clear();
        datas.set(chave, f);
      }
      return f.format(this);
    };
  };
  deData("toLocaleString", "qualquer");
  deData("toLocaleDateString", "data");
  deData("toLocaleTimeString", "hora");

  const original = Number.prototype.toLocaleString;
  Number.prototype.toLocaleString = function (this: number, locales?: unknown, options?: unknown): string {
    if (typeof locales !== "string" || !simples(options)) return original.call(this, locales as string, options as Intl.NumberFormatOptions);
    let chave: string;
    try { chave = `${locales}|${JSON.stringify(options)}`; } catch { return original.call(this, locales, options); }
    let f = numeros.get(chave);
    if (!f) {
      try { f = new Intl.NumberFormat(locales, options as Intl.NumberFormatOptions); } catch { return original.call(this, locales, options); }
      if (numeros.size >= LIMITE) numeros.clear();
      numeros.set(chave, f);
    }
    return f.format(Number(this));
  };
}
