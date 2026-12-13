/** Aviso das telas de um marketplace quando a empresa escolhida não é a ligada a ele. */
export default function OutraEmpresaML({ empresa, marketplace = "Mercado Livre" }: { empresa: string | null; marketplace?: string }) {
  return (
    <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-900">
      {marketplace === "Shopee" ? "A Shopee" : `O ${marketplace}`} está ligad{marketplace === "Shopee" ? "a" : "o"} à empresa <b>{empresa ?? "configurada"}</b>. Troque para ela no topo do menu para ver os anúncios, os pedidos, os custos e publicar.
    </p>
  );
}
