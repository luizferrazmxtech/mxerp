"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { participarPromocaoAcao, simularPromocaoAcao } from "@/lib/marketplaces/acoes";

const reais = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Entrar numa promoção do Mercado Livre. Antes de qualquer coisa mostra a margem no preço que vai valer: a da lista,
 * ou uma nova simulação quando o preço foi digitado. Só entra depois do "OK".
 */
export default function EntrarPromocao({ id, titulo, preco, comPreco, margem, lucro, margemMin, destaque }: {
  id: string; titulo: string; preco: number; comPreco: boolean; margem: number | null; lucro: number | null; margemMin: number; destaque: boolean;
}) {
  const router = useRouter();
  const [estado, setEstado] = useState<{ ok: boolean; mensagem: string } | null>(null);
  const [fase, setFase] = useState<"" | "simulando" | "entrando">("");

  async function enviar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const t = String(new FormData(e.currentTarget).get("preco") ?? "").trim();
    const digitado = comPreco ? Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t) : preco;
    if (comPreco && !(digitado > 0)) { setEstado({ ok: false, mensagem: "Informe o preço da promoção" }); return; }
    setEstado(null);
    let m = margem, l = lucro, min = margemMin;
    try {
      if (comPreco && Math.abs(digitado - preco) > 0.004) {
        setFase("simulando");
        const s = await simularPromocaoAcao(id, digitado);
        if (!s.ok) { setEstado(s); return; }
        m = s.margemPct ?? null; l = s.lucro ?? null; min = s.margemMinima ?? margemMin;
      }
      const conta = m == null ? "Sem produto ligado: não há conta de margem para este anúncio."
        : `Margem neste preço: ${m.toFixed(1).replace(".", ",")}%${l != null ? ` (${reais(l)} por unidade)` : ""}.${m < 0 ? " ATENÇÃO: o anúncio dá PREJUÍZO." : m < min ? ` ATENÇÃO: abaixo da margem mínima de ${min}%.` : ""}`;
      if (!window.confirm(`Colocar "${titulo}" na promoção${digitado ? ` por ${reais(digitado)}` : ""}?\n\n${conta}\n\nO preço muda na hora no Mercado Livre.`)) return;
      setFase("entrando");
      const f = new FormData();
      f.set("id", id); f.set("entrar", "1"); if (comPreco) f.set("preco", digitado.toFixed(2));
      setEstado(await participarPromocaoAcao(null, f));
      router.refresh();
    } finally { setFase(""); }
  }

  return (
    <form onSubmit={(e) => void enviar(e)} className="flex flex-wrap items-center gap-2">
      {comPreco && <input name="preco" defaultValue={preco ? preco.toFixed(2).replace(".", ",") : ""} inputMode="decimal" title="Preço na promoção. Mudando o valor, a margem é simulada de novo antes de confirmar." className="campo h-8 w-24 text-[12px]" />}
      <button className={`${destaque ? "btn" : "btn-sec"} h-8 text-[12px]`} disabled={!!fase}>{fase === "simulando" ? "Simulando…" : fase === "entrando" ? "Entrando…" : "Entrar"}</button>
      {estado && <span className={`text-[12px] ${estado.ok ? "text-emerald-700" : "text-red-700"}`}>{estado.mensagem}</span>}
    </form>
  );
}
