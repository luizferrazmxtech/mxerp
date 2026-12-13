import Icone from "@/components/Icone";

/**
 * Selo laranja "venda da Shopee": aparece no nº da venda nas listas, no topo da venda e nas linhas do histórico que
 * vieram da Shopee. `pedido` vira dica (title); com `link`, abre o pedido na Central do Vendedor.
 */
export default function SeloShopee({ pedido, texto, link, grande }: { pedido?: string | null; texto?: string; link?: boolean; grande?: boolean }) {
  const dica = pedido ? `Venda originada na Shopee · pedido nº ${pedido}` : "Venda originada na Shopee";
  const corpo = (
    <span title={dica} aria-label={dica}
      className={`inline-flex items-center gap-1 rounded-full border border-[#d7401f] bg-[#ee4d2d] font-semibold text-white ${grande ? "px-2 py-0.5 text-[12px]" : "px-1.5 text-[10px] leading-[16px]"}`}>
      <Icone nome="shopee" size={grande ? 14 : 11} strokeWidth={2.2} />{texto ?? "SP"}
    </span>
  );
  if (link && pedido) return <a href={`https://seller.shopee.com.br/portal/sale/order?search=${encodeURIComponent(pedido)}`} target="_blank" rel="noreferrer" className="no-underline">{corpo}</a>;
  return corpo;
}
