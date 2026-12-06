"use client";

/** Volta para a tela anterior (a página do cupom abre em outra aba pela venda: então fecha a aba). */
export default function BotaoVoltar() {
  return (
    <button type="button" className="btn-sec" onClick={() => (window.history.length > 1 ? window.history.back() : window.close())}>
      Voltar
    </button>
  );
}
