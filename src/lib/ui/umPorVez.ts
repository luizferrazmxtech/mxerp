/**
 * Ação em lote que depende de fora (prefeitura, SEFAZ, banco): cada item leva segundos, então vai um pedido por item
 * e a tela mostra a conta de verdade ("12 de 40 notas"). Num pedido só, a tela ficava parada até o último terminar e
 * uma queda no meio perdia a resposta inteira. Roda no navegador (BarraProgresso + este laço).
 */
export type ResultadoItem = { ok: boolean; mensagem: string } | null;
export type ResultadoUmPorVez = { ok: number; falhas: string[]; feitos: number; total: number; parou: "" | "erros" | "demorou" };

/** Um item que passe disto é dado como sem resposta, e o lote para ali (o que já foi feito continua feito). */
const LIMITE_ITEM_MS = 120000;

export async function rodarUmPorVez(
  ids: string[],
  cada: (id: string) => Promise<ResultadoItem>,
  aoAndar: (feitos: number, total: number) => void,
  opts: { pararComErros?: number; limiteMs?: number } = {},
): Promise<ResultadoUmPorVez> {
  const r: ResultadoUmPorVez = { ok: 0, falhas: [], feitos: 0, total: ids.length, parou: "" };
  aoAndar(0, ids.length);
  for (const id of ids) {
    let relogio: ReturnType<typeof setTimeout> | undefined;
    let um: ResultadoItem | "demorou";
    try {
      um = await Promise.race([
        cada(id),
        new Promise<"demorou">((ok) => { relogio = setTimeout(() => ok("demorou"), opts.limiteMs ?? LIMITE_ITEM_MS); }),
      ]);
    } catch (e) {
      um = { ok: false, mensagem: e instanceof Error && e.message ? e.message : "Falha ao falar com o servidor" };
    } finally { clearTimeout(relogio); }
    if (um === "demorou") { r.falhas.push("o servidor não respondeu a tempo"); r.parou = "demorou"; break; }
    if (um?.ok) r.ok++; else r.falhas.push(um?.mensagem || "sem resposta");
    r.feitos++;
    aoAndar(r.feitos, ids.length);
    // erro repetido costuma ser o mesmo para todos (certificado vencido, serviço fora do ar): não insiste no lote inteiro
    if (opts.pararComErros && r.falhas.length >= opts.pararComErros) { if (r.feitos < ids.length) r.parou = "erros"; break; }
  }
  return r;
}

/** "{ok} NFS-e autorizada(s)." + o que deu problema e, se parou no meio, até onde chegou. */
export function resumoUmPorVez(r: ResultadoUmPorVez, modelo: string, depois = "") {
  const n = (v: number) => v.toLocaleString("pt-BR");
  const base = modelo.replace("{ok}", n(r.ok)).replace("{total}", n(r.total));
  const falhas = r.falhas.length ? ` ${n(r.falhas.length)} com problema: ${r.falhas[0]}` : "";
  const parou = r.parou ? ` Parei em ${n(r.feitos)} de ${n(r.total)}${r.parou === "demorou" ? ": atualize a página (F5) em instantes para ver o que já foi feito" : ""}.` : "";
  return `${base}${falhas}${falhas && !/[.!?]$/.test(falhas) ? "." : ""}${parou}${!r.falhas.length && !r.parou && depois ? ` ${depois}` : ""}`;
}
