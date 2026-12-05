"use client";

import { useFormAcao } from "@/components/ui/useFormAcao";
import Link from "@/components/Link";
import { enviarExtrato, puxarInter, reavaliarSugestoes, type Estado } from "./actions";

function Msg({ e }: { e: Estado }) {
  return e ? <p className={`text-sm ${e.ok ? "text-emerald-700" : "text-red-700"}`}>{e.mensagem}</p> : null;
}

export function EnviarExtrato({ contas }: { contas: { id: string; nome: string }[] }) {
  const [e, , p, formAct] = useFormAcao<Estado>(enviarExtrato, null);
  return (
    <form {...formAct} className="cartao space-y-2 p-4">
      <div className="text-sm font-medium">Subir extrato (OFX, CSV ou Excel)</div>
      <div className="flex flex-wrap gap-2">
        <select name="contaBancariaId" className="campo w-48" required defaultValue="">
          <option value="" disabled>Conta…</option>
          {contas.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
        </select>
        <input type="file" name="arquivo" accept=".ofx,.csv,.txt,.xlsx" className="campo flex-1" required />
        <button className="btn" disabled={p}>{p ? "Lendo…" : "Enviar"}</button>
      </div>
      <Msg e={e} />
    </form>
  );
}

export function PuxarInter({ configurado, aviso, ultima }: { configurado: boolean; aviso?: string | null; ultima?: string | null }) {
  const [e, , p, formAct] = useFormAcao<Estado>(puxarInter, null);
  return (
    <form {...formAct} className="cartao space-y-2 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-medium">Banco Inter (API)</div>
        <Link href="/financeiro/conciliacao/inter" className="text-sm underline">{configurado ? "Configuração" : "Configurar"}</Link>
      </div>
      {configurado ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          Puxar os últimos
          <select name="dias" className="campo w-24" defaultValue="7">
            {[3, 7, 15, 30, 60, 90].map((d) => <option key={d} value={d}>{d} dias</option>)}
          </select>
          <button className="btn" disabled={p}>{p ? "Buscando…" : "Buscar extrato"}</button>
          <span className="text-slate-500">ou desde</span>
          <input type="date" name="desde" className="campo w-40" title="Extrato antigo: busca de 90 em 90 dias desde esta data (pode levar alguns minutos)" />
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3 text-sm text-slate-600">
          Ainda não configurada.
          <Link href="/financeiro/conciliacao/inter" className="btn">Configurar Banco Inter</Link>
        </div>
      )}
      {configurado && aviso && <p className="text-sm text-red-700">Último teste falhou: {aviso}</p>}
      {configurado && ultima && <p className="text-xs text-slate-500">{ultima}</p>}
      <Msg e={e} />
    </form>
  );
}

/** Refaz as sugestões de todas as linhas pendentes com as regras atuais e mostra o que mudou. */
export function ReavaliarSugestoes() {
  const [e, , p, formAct] = useFormAcao<Estado>(() => reavaliarSugestoes(), null);
  return (
    <form {...formAct} className="flex flex-wrap items-center gap-2">
      <button className="btn-sec" disabled={p} title="Refaz as sugestões de todas as linhas pendentes com as regras atuais (Pix × venda no Pix, boletos, regras aprendidas)">
        {p ? "Reavaliando…" : "Reavaliar sugestões"}
      </button>
      <Msg e={e} />
    </form>
  );
}
