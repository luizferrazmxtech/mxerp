/** Variações de produto (cor, tamanho…): funções sem banco, podem ir para o navegador. */

export type GradeSimples = { id: string; nome: string; variacoes: string[] };

/** Todas as combinações das grades, na ordem das grades: [{Cor:"Preto",Tamanho:"P"}, {Cor:"Preto",Tamanho:"M"}, …]. */
export function combinacoes(grades: GradeSimples[]): Record<string, string>[] {
  const usadas = grades.filter((g) => g.variacoes.some((v) => v.trim()));
  if (!usadas.length) return [];
  let res: Record<string, string>[] = [{}];
  for (const g of usadas) {
    const vs = g.variacoes.map((v) => v.trim()).filter(Boolean);
    res = res.flatMap((r) => vs.map((v) => ({ ...r, [g.nome]: v })));
  }
  return res;
}

/** "Preto / M" na ordem das grades (atributos de grades que saíram vão no fim). */
export function nomeVariacao(atributos: Record<string, string>, ordem: string[] = []): string {
  const chaves = [...ordem.filter((k) => k in atributos), ...Object.keys(atributos).filter((k) => !ordem.includes(k))];
  return chaves.map((k) => atributos[k]).filter(Boolean).join(" / ");
}

/** Chave para comparar combinações sem depender da ordem nem de maiúsculas. */
export function chaveAtributos(atributos: Record<string, string>): string {
  return Object.keys(atributos).sort().map((k) => `${k.toLowerCase()}=${(atributos[k] ?? "").trim().toLowerCase()}`).join("|");
}

/** Nome completo da variação, usado em venda, PDV, nota e etiqueta: "Vestido Floral - Preto / M". */
export const nomeProdutoVariacao = (nomePai: string, variacao: string) => (variacao ? `${nomePai.trim()} - ${variacao}` : nomePai.trim());
