/**
 * Quantos links estão levando a outra tela agora (o servidor ainda está montando a próxima).
 * Cada <Link> (components/Link) avisa aqui; a faixa do topo (ProgressoNavegacao) escuta.
 */
let pendentes = 0;
const ouvintes = new Set<() => void>();
const avisar = () => { for (const f of ouvintes) f(); };

export const navegando = {
  /** Um link começou a navegar; devolve a função que avisa o fim. */
  entrar() {
    pendentes++;
    avisar();
    let saiu = false;
    return () => {
      if (saiu) return;
      saiu = true;
      pendentes--;
      avisar();
    };
  },
  assinar(f: () => void) {
    ouvintes.add(f);
    return () => { ouvintes.delete(f); };
  },
  agora: () => pendentes > 0,
};
