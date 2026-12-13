/** Aviso das telas de um marketplace quando a empresa escolhida não é a ligada a ele. */
export default function OutraEmpresaML({ empresa, marketplace = "Mercado Livre", artigo }: { empresa: string | null; marketplace?: string; artigo?: "o" | "a" }) {
  const a = artigo ?? (marketplace === "Shopee" ? "a" : "o");
  return (
    <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-900">
      {a === "a" ? "A" : "O"} {marketplace} está ligad{a} à empresa <b>{empresa ?? "configurada"}</b>. Troque para ela no topo do menu para ver os anúncios, os pedidos, os custos e publicar.
    </p>
  );
}
