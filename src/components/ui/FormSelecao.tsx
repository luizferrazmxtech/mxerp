"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useFormAcao } from "@/components/ui/useFormAcao";
import Link from "@/components/Link";
import { BarraProgresso } from "@/components/ui/BarraCarregando";
import { navegando } from "@/lib/ui/navegando";
import { resumoUmPorVez, rodarUmPorVez } from "@/lib/ui/umPorVez";

type Resultado = { ok: boolean; mensagem: string } | null;

/**
 * Ação em massa sobre linhas marcadas (a tabela fica dentro do formulário, com caixas name="ids").
 *
 * Com `cada`, as marcadas vão uma por vez, com a conta de verdade na tela ("3 de 12 notas"): é para o que depende
 * de fora (emitir NFS-e na prefeitura), em que cada linha leva segundos. `resumo` é o texto final ("{ok} NFS-e
 * autorizada(s)."). Sem `cada`, a ação recebe todas de uma vez, como sempre.
 */
export default function FormSelecao({ acao, cada, unidade = "", resumo = "{ok} de {total} feitas.", titulo, botao, perigo, voltar, campos, confirmar, children }: {
  acao?: (r: Resultado, f: FormData) => Promise<Resultado>;
  cada?: (id: string) => Promise<Resultado>; unidade?: string; resumo?: string;
  titulo: string; botao: string; perigo?: boolean; voltar: string;
  campos?: React.ReactNode; confirmar?: string; children: React.ReactNode;
}) {
  const [estadoAcao, , pendenteAcao, formEnviar] = useFormAcao<Resultado>(acao ?? (async () => null), null);
  const router = useRouter();
  const [andamento, setAndamento] = useState<{ feito: number; total: number } | null>(null);
  const [rodando, setRodando] = useState(false);
  const [estadoCada, setEstadoCada] = useState<Resultado>(null);
  const estado = cada ? estadoCada : estadoAcao;
  const pendente = pendenteAcao || rodando;

  async function umPorVez(form: HTMLFormElement) {
    if (!cada) return;
    const ids = new FormData(form).getAll("ids").map(String);
    if (!ids.length) { setEstadoCada({ ok: false, mensagem: "Marque as linhas na lista" }); return; }
    setRodando(true); setEstadoCada(null);
    const calar = navegando.calar(); // a barra daqui já mostra o andamento
    try {
      // tenta todas: o problema de uma linha (cliente sem endereço, serviço sem código) não é o das outras
      const r = await rodarUmPorVez(ids, cada, (feito, total) => setAndamento({ feito, total }));
      setEstadoCada({ ok: !r.falhas.length, mensagem: resumoUmPorVez(r, resumo) });
    } finally {
      setAndamento(null); setRodando(false); calar();
      router.refresh();
    }
  }

  return (
    // o onSubmit do useFormAcao é quem envia para a ação: aqui só pergunta antes (sobrescrever o onSubmit fazia o
    // navegador enviar o formulário como GET para a própria lista, e nada acontecia)
    <form ref={formEnviar.ref} onSubmit={(e) => {
      if (confirmar && !window.confirm(confirmar)) { e.preventDefault(); return; }
      if (cada) { e.preventDefault(); void umPorVez(e.currentTarget); return; }
      formEnviar.onSubmit(e);
    }}>
      <div className={`mb-2 rounded border px-3 py-2 text-[13px] ${perigo ? "border-red-200 bg-red-50 text-red-800" : "border-sky-200 bg-sky-50 text-slate-800"}`}>
        <div className="flex flex-wrap items-center gap-3">
          <b>{titulo}</b>
          <label className="flex items-center gap-1"><input type="checkbox" onChange={(e) => document.querySelectorAll<HTMLInputElement>("input[name=ids]").forEach((c) => { c.checked = e.target.checked; })} /> marcar todos da página</label>
          <span className="ml-auto flex gap-2">
            <Link href={voltar} className="btn-sec py-1">Cancelar</Link>
            <button className="btn py-1" disabled={pendente} style={perigo ? { background: "#dc2626" } : undefined}>{pendente ? "Aguarde…" : botao}</button>
          </span>
        </div>
        {campos && <div className="mt-2 grid gap-2 sm:grid-cols-3 lg:grid-cols-6">{campos}</div>}
      </div>
      {andamento && <div className="mb-2"><BarraProgresso titulo={`${titulo}…`} feito={andamento.feito} total={andamento.total} unidade={unidade} /></div>}
      {estado && <div className={`mb-2 rounded px-3 py-2 text-[13px] ${estado.ok ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}>{estado.mensagem}</div>}
      {children}
    </form>
  );
}

/** Formulário simples com resposta (usado em painéis como "Ajustar valores em massa"). */
export function FormAcao({ acao, children, className }: { acao: (r: Resultado, f: FormData) => Promise<Resultado>; children: React.ReactNode; className?: string }) {
  const [estado, , pendente, formEnviar] = useFormAcao<Resultado>(acao, null);
  return (
    <form {...formEnviar} className={className}>
      <fieldset disabled={pendente} className="contents">{children}</fieldset>
      {estado && <p className={`mt-2 text-[13px] ${estado.ok ? "text-emerald-700" : "text-red-700"}`}>{estado.mensagem}</p>}
    </form>
  );
}
