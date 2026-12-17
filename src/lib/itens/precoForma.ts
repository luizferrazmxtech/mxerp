/**
 * Preço à vista × parcelado pela forma de pagamento (sem prisma: o formulário e o PDV usam no navegador).
 *
 * A empresa marca uma tabela de valor como "à vista" e/ou outra como "parcelado" (Valores de venda) e marca, em
 * cada forma de pagamento, se com ela vale o preço à vista (dinheiro, débito e Pix nascem marcadas). Quando TODAS
 * as formas do documento estão marcadas, os itens usam a tabela à vista; com qualquer outra forma (cartão de
 * crédito, boleto, financiamento…), usam a parcelada.
 */

/**
 * As tabelas em jogo. Loja só com tabela à vista: a parcelada é a padrão; só com parcelada: a à vista é a padrão.
 * `soAVista` são as outras tabelas que só aceitam as formas com preço à vista (ex.: "Revenda" só com Pix, dinheiro
 * ou débito): com qualquer outra forma, os itens delas também vão para a parcelada. Loja sem o par à vista/parcelado
 * mas com tabela restrita: `avista` e `parcelado` são a mesma tabela (a padrão), que é para onde os itens vão.
 */
export type TabelasPorForma = { avista: string; parcelado: string; soAVista?: string[] };

export function tabelasPorForma(uso: { avista: string | null; parcelado: string | null }, padrao: string | null, restritas: string[] = []): TabelasPorForma | null {
  const avista = uso.avista ?? padrao, parcelado = uso.parcelado ?? padrao;
  const par = (uso.avista || uso.parcelado) && avista && parcelado && avista !== parcelado ? { avista, parcelado } : null;
  // restrita que já é o destino (a parcelada ou a padrão) não tem para onde ir: fica sem restrição
  const destino = par?.parcelado ?? padrao;
  const soAVista = [...new Set(restritas)].filter((id) => id !== destino && id !== par?.avista);
  if (par) return soAVista.length ? { ...par, soAVista } : par;
  return soAVista.length && destino ? { avista: destino, parcelado: destino, soAVista } : null;
}

/** A empresa tem o par de tabelas à vista × parcelado (e não só tabela restrita)? */
export const temParAVista = (t: TabelasPorForma | null | undefined): t is TabelasPorForma => !!t && t.avista !== t.parcelado;

/** A tabela só pode ser usada com as formas de pagamento com preço à vista? */
export const exigeAVista = (t: TabelasPorForma | null | undefined, tipoValorId: string) =>
  !!t && ((t.avista !== t.parcelado && tipoValorId === t.avista) || !!t.soAVista?.includes(tipoValorId));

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
  if (!vale && exigeAVista(tabelas, tipoValorId)) return tabelas.parcelado;
  return tipoValorId;
}

type Linha = { tipoValorId: string; valorUnit: string; valores?: { tipoValorId: string; valor: number }[]; avulso?: boolean };
const numero = (s: string) => Number(s.replace(/\./g, "").replace(",", ".")) || 0;

/**
 * Passa os itens da tabela à vista (e das tabelas que só aceitam forma à vista) para a parcelada quando a forma de
 * pagamento muda; de volta, os da parcelada vão para a à vista (a tabela restrita o usuário escolhe de novo).
 * Fica como está: item em outra tabela, item avulso, item com valor digitado à mão (diferente do valor da tabela
 * em que está) e item sem valor na tabela de destino (`semPreco`).
 */
export function ajustarPrecos<L extends Linha>(linhas: L[], tabelas: TabelasPorForma | null | undefined, vale: boolean | null, fmt: (v: number) => string) {
  let trocados = 0, semPreco = 0, manuais = 0;
  if (!tabelas || vale === null) return { linhas, trocados, semPreco, manuais };
  const destino = vale ? tabelas.avista : tabelas.parcelado;
  // com forma à vista, voltam os itens da parcelada; sem ela, saem os da à vista e os das tabelas restritas
  const sai = (id: string) => (vale ? id === tabelas.parcelado && id !== destino : exigeAVista(tabelas, id));
  const novas = linhas.map((l) => {
    if (l.avulso || !sai(l.tipoValorId) || !l.valores) return l;
    const atual = l.valores.find((v) => v.tipoValorId === l.tipoValorId)?.valor;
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

/** Tabela que o operador escolhe no PDV (padrão: parcelado). */
export type TabelaPdv = "AVISTA" | "PARCELADO";

/**
 * PDV: vale o preço à vista? Só quando o operador escolheu a tabela à vista E nenhuma forma escolhida recusa o preço
 * à vista (cartão de crédito, boleto…). Com a tabela parcelado, fica o parcelado mesmo pagando em Pix ou dinheiro.
 */
export function aVistaNoPdv(tabela: TabelaPdv, vale: boolean | null): boolean {
  return tabela === "AVISTA" && vale !== false;
}
