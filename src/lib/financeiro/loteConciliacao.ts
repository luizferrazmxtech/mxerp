/**
 * Confirmação em lote da conciliação, enviada em partes para a tela mostrar a conta de verdade ("120 de 400 linhas")
 * em vez de um botão parado em "Conciliando…". Fica fora do arquivo de ações porque roda no navegador.
 */
export type ResultadoLote = { baixadas: number; lancadas: number; erros: string[]; feitos: string[] };

/** Primeira parte pequena, para a barra andar logo; depois o tamanho se ajusta ao tempo que o servidor leva. */
export const PARTE_INICIAL = 10;
const PARTE_MIN = 5, PARTE_MAX = 60;
/** Cada parte deve levar perto disto: a barra anda cerca de uma vez por segundo. */
const ALVO_MS = 1200;
/** Uma parte que passe disto é dada como perdida (o que já foi feito continua feito). */
const LIMITE_PARTE_MS = 90000;

export function mensagemDoLote(r: Pick<ResultadoLote, "baixadas" | "lancadas" | "erros">) {
  const { baixadas, lancadas, erros } = r;
  const partes = [baixadas && `${baixadas} conta${baixadas > 1 ? "s" : ""} baixada${baixadas > 1 ? "s" : ""}`, lancadas && `${lancadas} lançamento${lancadas > 1 ? "s" : ""} avulso${lancadas > 1 ? "s" : ""}`].filter(Boolean).join(" e ");
  return `${partes || "Nada conciliado"}.${erros.length ? ` ${erros.length} com erro: ${[...new Set(erros)].slice(0, 2).join("; ")}` : ""}`;
}

/** Tamanho da próxima parte, pelo tempo que a anterior levou. */
export function proximaParte(tamanho: number, ms: number) {
  if (!(ms > 0)) return Math.min(PARTE_MAX, tamanho * 2);
  return Math.max(PARTE_MIN, Math.min(PARTE_MAX, Math.round((tamanho * ALVO_MS) / ms)));
}

/**
 * Envia os itens em partes, uma depois da outra, avisando o andamento. `enviar` recebe a parte e se ela é a última
 * (só a última manda a tela se atualizar). Se uma parte falhar ou não responder, para ali: o que já foi feito
 * continua feito e a mensagem diz até onde chegou (`parou`).
 */
export async function confirmarEmPartes<T>(
  itens: T[],
  enviar: (parte: T[], ultima: boolean) => Promise<ResultadoLote | null>,
  aoAndar: (feito: number, total: number) => void,
  opts: { limiteMs?: number; agora?: () => number } = {},
): Promise<{ ok: boolean; mensagem: string; feitos: string[]; parou: boolean }> {
  const agora = opts.agora ?? (() => Date.now());
  const limiteMs = opts.limiteMs ?? LIMITE_PARTE_MS;
  const soma: ResultadoLote = { baixadas: 0, lancadas: 0, erros: [], feitos: [] };
  let pos = 0, tamanho = PARTE_INICIAL;
  aoAndar(0, itens.length);
  while (pos < itens.length) {
    const parte = itens.slice(pos, pos + tamanho);
    const ultima = pos + parte.length >= itens.length;
    const inicio = agora();
    let relogio: ReturnType<typeof setTimeout> | undefined;
    let r: ResultadoLote | null | "demorou" | "falhou";
    try {
      r = await Promise.race([
        enviar(parte, ultima),
        new Promise<"demorou">((ok) => { relogio = setTimeout(() => ok("demorou"), limiteMs); }),
      ]);
    } catch { r = "falhou"; } finally { clearTimeout(relogio); }
    if (!r || r === "demorou" || r === "falhou") {
      const motivo = r === "demorou" ? "O servidor está demorando para responder" : "Falha ao falar com o servidor";
      return {
        ok: false, parou: true, feitos: soma.feitos,
        mensagem: `${motivo}. Parei em ${pos.toLocaleString("pt-BR")} de ${itens.length.toLocaleString("pt-BR")} linhas (${mensagemDoLote(soma).replace(/\.$/, "")}). Atualize a página (F5) em instantes e confirme o que faltou.`,
      };
    }
    soma.baixadas += r.baixadas; soma.lancadas += r.lancadas;
    soma.erros.push(...r.erros); soma.feitos.push(...r.feitos);
    pos += parte.length;
    aoAndar(pos, itens.length);
    tamanho = proximaParte(tamanho, agora() - inicio);
  }
  return { ok: !soma.erros.length, parou: false, feitos: soma.feitos, mensagem: mensagemDoLote(soma) };
}
