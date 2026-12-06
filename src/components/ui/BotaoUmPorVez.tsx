"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { BarraProgresso } from "@/components/ui/BarraCarregando";
import { navegando } from "@/lib/ui/navegando";
import { resumoUmPorVez, rodarUmPorVez, type ResultadoItem } from "@/lib/ui/umPorVez";

/**
 * Botão de uma ação em lote feita item por item, com a conta de verdade na tela ("12 de 20 notas"). `listar` diz
 * quais itens entram (o servidor decide) e `cada` faz um. Para lote que depende de fora (SEFAZ, prefeitura, banco).
 */
export default function BotaoUmPorVez({ listar, cada, rotulo, titulo, unidade, resumo, depois, vazio = "Nada a fazer.", secundario, pararComErros = 3 }: {
  listar: () => Promise<string[]>; cada: (id: string) => Promise<ResultadoItem>;
  rotulo: string; titulo: string; unidade: string;
  /** "Ciência registrada em {ok} nota(s)." */
  resumo: string; depois?: string; vazio?: string; secundario?: boolean; pararComErros?: number;
}) {
  const router = useRouter();
  const [andamento, setAndamento] = useState<{ feito: number; total: number } | null>(null);
  const [pendente, setPendente] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; mensagem: string } | null>(null);
  async function rodar() {
    setPendente(true); setMsg(null);
    const voltar = navegando.calar(); // a barra daqui já mostra o andamento
    try {
      const ids = await listar();
      if (!ids.length) { setMsg({ ok: true, mensagem: vazio }); return; }
      const r = await rodarUmPorVez(ids, cada, (feito, total) => setAndamento({ feito, total }), { pararComErros });
      setMsg({ ok: !r.falhas.length, mensagem: resumoUmPorVez(r, resumo, depois) });
    } catch (e) {
      setMsg({ ok: false, mensagem: e instanceof Error && e.message ? e.message : "Falha ao falar com o servidor. Atualize a página e tente de novo." });
    } finally {
      setAndamento(null); setPendente(false); voltar();
      router.refresh();
    }
  }
  return (
    <div className="space-y-2">
      <button type="button" className={secundario ? "btn-sec" : "btn"} disabled={pendente} onClick={rodar}>{pendente ? "Aguarde…" : rotulo}</button>
      {andamento && <div className="min-w-[260px]"><BarraProgresso titulo={titulo} feito={andamento.feito} total={andamento.total} unidade={unidade} /></div>}
      {msg && <p className={`text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.mensagem}</p>}
    </div>
  );
}
