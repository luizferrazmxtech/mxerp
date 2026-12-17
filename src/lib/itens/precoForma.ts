/**
 * Preço à vista × parcelado pela forma de pagamento (sem prisma: o formulário e o PDV usam no navegador).
 *
 * A empresa marca uma tabela de valor como "à vista" e/ou outra como "parcelado" (Valores de venda) e marca, em
 * cada forma de pagamento, se com ela vale o preço à vista (dinheiro, débito e Pix nascem marcadas). Quando TODAS
 * as formas do documento estão marcadas, os itens usam a tabela à vista; com qualquer outra forma (cartão de
 * crédito, boleto, financiamento…), usam a parcelada.
 */

/** As duas tabelas em jogo. Loja só com tabela à vista: a parcelada é a padrão; só com parcelada: a à vista é a padrão. */
export type TabelasPorForma = { avista: string; parcelado: string };

export function tabelasPorForma(uso: { avista: string | null; parcelado: string | null }, padrao: string | null): TabelasPorForma | null {
  if (!uso.avista && !uso.parcelado) return null;
  const avista = uso.avista ?? padrao, parcelado = uso.parcelado ?? padrao;
  return avista && parcelado && avista !== parcelado ? { avista, parcelado } : null;
}

/**
 * true = todas as formas escolhidas aceitam o preço à vista; false = alguma não aceita; null = nenhuma forma
 * escolhida ainda (não mexe em nada).
 */
export function valeAVista(formas: ({ precoAVista?: boolean } | undefined)[]): boolean | null {
  const usadas = formas.filter((f): f is { precoAVista?: boolean } => !!f);
  return usadas.length ? usadas.every((f) => !!f.precoAVista) : null;
}

/** Tabela em que um item novo entra: a pedida, trocada pela à vista ou pela parcelada conforme a forma. */
export function tabelaDoItem(tipoValorId: string, tabelas: TabelasPorForma | null | undefined, vale: boolean | null): string {
  if (!tabelas || vale === null) return tipoValorId;
  if (vale && tipoValorId === tabelas.parcelado) return tabelas.avista;
  if (!vale && tipoValorId === tabelas.avista) return tabelas.parcelado;
  return tipoValorId;
}

type Linha = { tipoValorId: string; valorUnit: string; valores?: { tipoValorId: string; valor: number }[]; avulso?: boolean };
const numero = (s: string) => Number(s.replace(/\./g, "").replace(",", ".")) || 0;

/**
 * Passa os itens da tabela à vista para a parcelada (ou de volta) quando a forma de pagamento muda.
 * Fica como está: item em outra tabela, item avulso, item com valor digitado à mão (diferente do valor da tabela
 * em que está) e item sem valor na tabela de destino (`semPreco`).
 */
export function ajustarPrecos<L extends Linha>(linhas: L[], tabelas: TabelasPorForma | null | undefined, vale: boolean | null, fmt: (v: number) => string) {
  let trocados = 0, semPreco = 0, manuais = 0;
  if (!tabelas || vale === null) return { linhas, trocados, semPreco, manuais };
  const origem = vale ? tabelas.parcelado : tabelas.avista, destino = vale ? tabelas.avista : tabelas.parcelado;
  const novas = linhas.map((l) => {
    if (l.avulso || l.tipoValorId !== origem || !l.valores) return l;
    const atual = l.valores.find((v) => v.tipoValorId === origem)?.valor;
    if (atual === undefined || Math.abs(atual - numero(l.valorUnit)) > 0.005) { manuais++; return l; }
    const novo = l.valores.find((v) => v.tipoValorId === destino)?.valor ?? 0;
    if (!(novo > 0)) { semPreco++; return l; }
    trocados++;
    return { ...l, tipoValorId: destino, valorUnit: fmt(novo) };
  });
  return { linhas: trocados ? novas : linhas, trocados, semPreco, manuais };
}

/** PDV: preço do item pela forma (o item guarda os dois preços; sem preço parcelado, fica o à vista). */
export function precoPelaForma(p: { avista: number; parcelado: number | null }, vale: boolean | null): number {
  return vale === false && p.parcelado && p.parcelado > 0 ? p.parcelado : p.avista;
}
