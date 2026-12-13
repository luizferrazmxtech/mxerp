import Icone from "@/components/Icone";
import { infoCanal, noCanal } from "@/lib/marketplaces/motor/canais";
import SeloML from "./SeloML";
import SeloShopee from "./SeloShopee";

/**
 * Selo "venda do marketplace" para qualquer canal (Mercado Livre, Shopee, TikTok Shop…): no nº da venda nas listas,
 * no topo da venda e nas linhas do histórico. `pedido` vira dica (title); com `link`, abre o pedido na central do vendedor.
 */
export default function SeloCanal({ canal, pedido, texto, link, grande }: { canal: string; pedido?: string | null; texto?: string; link?: boolean; grande?: boolean }) {
  if (canal === "SHOPEE") return <SeloShopee pedido={pedido} texto={texto} link={link} grande={grande} />;
  const c = infoCanal(canal);
  if (!c) return <SeloML pedido={pedido} texto={texto} link={link} grande={grande} />;
  const dica = `Venda originada ${noCanal(c)}${pedido ? ` · pedido nº ${pedido}` : ""}`;
  const corpo = (
    <span title={dica} aria-label={dica} style={{ background: c.cor, borderColor: c.corBorda, color: c.corTexto }}
      className={`inline-flex items-center gap-1 rounded-full border font-semibold ${grande ? "px-2 py-0.5 text-[12px]" : "px-1.5 text-[10px] leading-[16px]"}`}>
      <Icone nome={c.icone} size={grande ? 14 : 11} strokeWidth={2.2} />{texto ?? c.sigla}
    </span>
  );
  if (link && pedido) return <a href={c.linkPedido(pedido)} target="_blank" rel="noreferrer" className="no-underline">{corpo}</a>;
  return corpo;
}
