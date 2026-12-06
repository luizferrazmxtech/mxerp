"use client";

import { useRouter } from "next/navigation";
import { useFormStatus } from "react-dom";
import { desfazer } from "./actions";

function Botao() {
  const { pending } = useFormStatus();
  return <button disabled={pending} className="text-sm text-slate-600 underline disabled:opacity-50">{pending ? "desfazendo…" : "desfazer"}</button>;
}

/**
 * "desfazer" de uma linha conciliada. Pede a tela de novo depois de desfazer: só com a resposta da ação a lista e
 * os números das abas continuavam os antigos até recarregar a página.
 */
export default function Desfazer({ transacaoId, aoDesfazer }: { transacaoId: string; aoDesfazer?: () => void }) {
  const router = useRouter();
  return (
    <form action={async (f) => { await desfazer(f); aoDesfazer?.(); router.refresh(); }}>
      <input type="hidden" name="transacaoId" value={transacaoId} />
      <Botao />
    </form>
  );
}
