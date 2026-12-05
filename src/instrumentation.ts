/** Roda uma vez quando o servidor sobe: liga o medidor de desempenho (src/lib/desempenho). */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const { ligarMedidor } = await import("@/lib/desempenho/ligar");
    ligarMedidor();
  } catch (e) {
    console.warn("[desempenho] medidor não ligou:", e instanceof Error ? e.message : e);
  }
}
