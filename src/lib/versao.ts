/**
 * Versão que está rodando: gravada na imagem Docker pelo ./vps/mxerp.sh atualizar (função construir), a partir do
 * git da VPS. Serve para saber pela tela se a VPS já está com o último PR juntado (07/12: ela estava no #183 e se
 * achava que tinha o #184 e o #185). O mesmo arquivo existe na Central (central/src/lib/versao.ts).
 *   MXERP_VERSAO_COMMIT  commit curto (ex.: c41976c)
 *   MXERP_VERSAO_PR      último PR juntado (ex.: 183), tirado da mensagem do merge
 *   MXERP_VERSAO_DATA    quando esse commit foi feito no GitHub (ISO)
 *   MXERP_VERSAO_MONTADA quando a VPS montou esta versão, ou seja, quando foi atualizada (ISO)
 * Sem essas variáveis (rodando no PC com npm run dev) é "versão de desenvolvimento".
 */
export type Versao = { commit: string | null; pr: string | null; data: string | null; montadaEm: string | null };

const limpo = (v: string | undefined) => (v && v.trim() ? v.trim() : null);

export function versaoAtual(): Versao {
  return {
    commit: limpo(process.env.MXERP_VERSAO_COMMIT),
    pr: limpo(process.env.MXERP_VERSAO_PR),
    data: limpo(process.env.MXERP_VERSAO_DATA),
    montadaEm: limpo(process.env.MXERP_VERSAO_MONTADA),
  };
}

/** "PR #183 · c41976c" (ou só o commit, ou "desenvolvimento") */
export function nomeVersao(v: Partial<Versao> | null | undefined): string {
  if (!v?.commit) return "desenvolvimento";
  return v.pr ? `PR #${v.pr} · ${v.commit}` : v.commit;
}

/** "07/12/2026 00:18" no horário de São Paulo */
export function quandoVersao(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Mesma versão? (pelo commit; sem commit não dá para comparar) */
export function mesmaVersao(a: Partial<Versao> | null | undefined, b: Partial<Versao> | null | undefined): boolean | null {
  if (!a?.commit || !b?.commit) return null;
  return a.commit === b.commit;
}
