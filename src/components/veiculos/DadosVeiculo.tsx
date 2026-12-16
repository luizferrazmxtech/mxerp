import type { Veiculo } from "@prisma/client";
import Link from "@/components/Link";
import { brl, dataSP } from "@/lib/ui/format";
import { CORES_DENATRAN, nomeCambio, nomeCombustivel, nomeCondicao, nomeTipo, placaFmt } from "@/lib/veiculos/tipos";

/** Ficha do veículo na lateral da tela do produto (loja de veículos). */
export default function DadosVeiculo({ v, editar }: { v: Veiculo; editar: string }) {
  const ano = v.anoFabricacao && v.anoModelo ? `${v.anoFabricacao}/${v.anoModelo}` : v.anoModelo ?? v.anoFabricacao;
  const linhas: [string, React.ReactNode][] = [
    ["Condição", `${nomeCondicao(v.condicao)} · ${nomeTipo(v.tipo)}`],
    ["Marca/modelo", [v.marca, v.modelo, v.versao].filter(Boolean).join(" ")],
    ["Ano", ano],
    ["Placa", placaFmt(v.placa)],
    ["Chassi", v.chassi],
    ["RENAVAM", v.renavam],
    ["Cor", v.cor || CORES_DENATRAN.find((c) => c.valor === v.corDenatran)?.nome],
    ["Combustível", nomeCombustivel(v.combustivel)],
    ["Câmbio", nomeCambio(v.cambio)],
    ["Km", v.km == null ? null : v.km.toLocaleString("pt-BR")],
    ["Motor", v.numeroMotor],
    ["FIPE", v.valorFipe == null ? v.codigoFipe : `${brl(v.valorFipe)}${v.codigoFipe ? ` (${v.codigoFipe})` : ""}`],
    ["Entrada", v.dataEntrada ? dataSP(v.dataEntrada) : null],
  ];
  return (
    <div className="mt-3 border-t pt-3">
      <div className="mb-1 flex items-center justify-between"><b className="text-[13px]">Veículo</b><Link href={editar} className="text-[12px] text-marca hover:underline">editar</Link></div>
      <dl className="space-y-0.5">
        {linhas.filter(([, x]) => x != null && x !== "").map(([r, x]) => <div key={r}><b>{r}:</b> <span className={r === "Placa" || r === "Chassi" ? "font-mono" : ""}>{x}</span></div>)}
      </dl>
      {v.opcionais.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">{v.opcionais.map((o) => <span key={o} className="rounded-full border border-slate-300 px-2 text-[11px] text-slate-600">{o}</span>)}</div>
      )}
      {v.observacoes && <p className="mt-2 whitespace-pre-line text-[12px] text-slate-600">{v.observacoes}</p>}
    </div>
  );
}
