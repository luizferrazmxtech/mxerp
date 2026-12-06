/**
 * Colunas visíveis de uma lista para o usuário (preferência salva) ou as padrão.
 * `novas`: colunas criadas depois que o usuário já tinha salvo a escolha. Elas aparecem para ele também, a não ser que
 * ele as tenha desmarcado: "Gerenciar colunas" grava cada coluna desmarcada como "-chave".
 */
export function colunasVisiveis(preferencias: unknown, lista: string, todas: { chave: string }[], padrao: string[], novas: string[] = []) {
  const salvas = (preferencias as { colunas?: Record<string, string[]> } | null)?.colunas?.[lista];
  const validas = salvas?.filter((c) => todas.some((t) => t.chave === c));
  if (!validas?.length) return padrao;
  const faltam = novas.filter((c) => !salvas!.includes(c) && !salvas!.includes(`-${c}`) && todas.some((t) => t.chave === c));
  return faltam.length ? todas.map((t) => t.chave).filter((c) => validas.includes(c) || faltam.includes(c)) : validas;
}
