/**
 * O que está esperando o servidor agora, para a faixa do topo e a barra de progresso (ProgressoNavegacao).
 *   "tela": a próxima tela está sendo montada (link, busca, troca de filtro, atualização depois de gravar)
 *   "acao": uma ação está rodando (gravar, importar, emitir, conciliar)
 * Cada <Link> (components/Link) avisa aqui, e o ProgressoNavegacao avisa por todo o resto que fala com o servidor.
 */
export type TipoEspera = "tela" | "acao";
const pendentes: Record<TipoEspera, number> = { tela: 0, acao: 0 };
let calado = 0;
const ouvintes = new Set<() => void>();
const avisar = () => { for (const f of ouvintes) f(); };

export const navegando = {
  /** Uma espera começou; devolve a função que avisa o fim. */
  entrar(tipo: TipoEspera = "tela") {
    pendentes[tipo]++;
    avisar();
    let saiu = false;
    return () => {
      if (saiu) return;
      saiu = true;
      pendentes[tipo]--;
      avisar();
    };
  },
  assinar(f: () => void) {
    ouvintes.add(f);
    return () => { ouvintes.delete(f); };
  },
  /**
   * A tela já mostra o próprio progresso (painel das abas da conciliação, barra com a conta de verdade): a barra geral
   * fica quieta até a função devolvida ser chamada, para não aparecerem duas.
   */
  calar() {
    calado++;
    avisar();
    let voltou = false;
    return () => {
      if (voltou) return;
      voltou = true;
      calado--;
      avisar();
    };
  },
  /** "" quando nada espera. Com as duas ao mesmo tempo, vale a ação (é ela que a pessoa pediu). */
  agora: (): "" | TipoEspera => (calado > 0 ? "" : pendentes.acao > 0 ? "acao" : pendentes.tela > 0 ? "tela" : ""),
};
