/** Aviso das telas do Mercado Livre quando a empresa escolhida não é a do Mercado Livre. */
export default function OutraEmpresaML({ empresa }: { empresa: string | null }) {
  return (
    <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-900">
      O Mercado Livre está ligado à empresa <b>{empresa ?? "configurada"}</b>. Troque para ela no topo do menu para ver os anúncios, os custos e publicar.
    </p>
  );
}
