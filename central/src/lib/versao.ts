/**
 * Versão rodando, gravada na imagem pelo ./vps/mxerp.sh (construir): número do PR (do merge), commit e quando a
 * imagem foi montada (= quando a VPS foi atualizada). Fora da VPS (PC, testes) fica vazio.
 */
export function versao() {
  const pr = process.env.MXERP_VERSAO_PR || "";
  const commit = process.env.MXERP_VERSAO || "";
  const quando = process.env.MXERP_CONSTRUIDO ? new Date(process.env.MXERP_CONSTRUIDO) : null;
  if (!commit) return null;
  const em = quando && !Number.isNaN(quando.getTime())
    ? quando.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })
    : null;
  return { pr, commit, atualizadoEm: quando?.toISOString() ?? null, texto: `Versão ${pr ? `#${pr}` : commit}${em ? ` · atualizada em ${em}` : ""}` };
}
