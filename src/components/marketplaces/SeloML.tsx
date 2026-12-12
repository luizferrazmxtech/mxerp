import Icone from "@/components/Icone";

/**
 * Selo amarelo "venda do Mercado Livre": aparece no nº da venda nas listas, no topo da venda e nas linhas do
 * histórico que vieram do Mercado Livre. `pedido` vira dica (title) e, com `link`, abre o pedido no Mercado Livre.
 */
export default function SeloML({ pedido, texto, link, grande }: { pedido?: string | null; texto?: string; link?: boolean; grande?: boolean }) {
  const dica = pedido ? `Venda originada no Mercado Livre · pedido nº ${pedido}` : "Venda originada no Mercado Livre";
  const corpo = (
    <span title={dica} aria-label={dica}
      className={`inline-flex items-center gap-1 rounded-full border border-[#e6cf00] bg-[#fff159] font-semibold text-[#2d3277] ${grande ? "px-2 py-0.5 text-[12px]" : "px-1.5 text-[10px] leading-[16px]"}`}>
      <Icone nome="mercadolivre" size={grande ? 14 : 11} strokeWidth={2.2} />{texto ?? "ML"}
    </span>
  );
  if (link && pedido) return <a href={`https://www.mercadolivre.com.br/vendas/${pedido}/detalhe`} target="_blank" rel="noreferrer" className="no-underline">{corpo}</a>;
  return corpo;
}
