/**
 * Roda uma vez quando o servidor sobe: liga o reaproveitamento dos formatadores de data e número e o medidor de
 * desempenho (src/lib/desempenho).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const { acelerarFormatacao } = await import("@/lib/desempenho/formatadores");
    acelerarFormatacao();
  } catch (e) {
    console.warn("[desempenho] formatadores não ligaram:", e instanceof Error ? e.message : e);
  }
  try {
    const { ligarMedidor } = await import("@/lib/desempenho/ligar");
    ligarMedidor();
  } catch (e) {
    console.warn("[desempenho] medidor não ligou:", e instanceof Error ? e.message : e);
  }
}
