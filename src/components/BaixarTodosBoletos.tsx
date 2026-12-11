"use client";
import { useState } from "react";
import Icone from "@/components/Icone";
import { nomeDoArquivo } from "@/lib/ui/nomeDoArquivo";

/** Baixa num .zip os PDFs de todos os boletos em aberto da OS/venda (um por parcela, com o nome padrão). */
export default function BaixarTodosBoletos({ tipo, id, quantos }: { tipo: "OS" | "VENDA"; id: string; quantos: number }) {
  const [baixando, setBaixando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  if (quantos < 2) return null;
  async function baixar() {
    setBaixando(true);
    setErro(null);
    try {
      const url = `/api/boletos/todos?tipo=${tipo}&id=${encodeURIComponent(id)}`;
      const r = await fetch(url);
      if (!r.ok) throw new Error((await r.text()) || `Erro ${r.status}`);
      const blob = await r.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = nomeDoArquivo(r.headers.get("Content-Disposition"), url);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e) {
      setErro(e instanceof Error ? e.message : String(e));
    } finally {
      setBaixando(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 px-1">
      <button type="button" onClick={baixar} disabled={baixando} className="btn-sec">
        {baixando ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-300 border-t-marca" /> : <Icone nome="imprimir" size={14} />}
        {baixando ? `Baixando ${quantos} boletos do Inter...` : `Baixar todos os boletos (${quantos})`}
      </button>
      {erro && <span className="whitespace-pre-line text-[12px] text-red-700">{erro}</span>}
    </div>
  );
}
