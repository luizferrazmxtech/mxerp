import Link from "next/link";
import type { Fatura } from "@prisma/client";
import { dataBR, diaSP, moeda } from "@/lib/datas";
import { acaoFatura } from "@/app/acoes";
import { Pilula } from "./ui";

/** Campos da NFS-e que a lista mostra (sem o XML). */
export const NOTA_LISTA = { id: true, situacao: true, numero: true, numeroNfse: true, serie: true, motivo: true, emailEm: true, chave: true } as const;
type Nota = { id: string; situacao: string; numero: number; numeroNfse: number | null; serie: number; motivo: string | null; emailEm: Date | null; chave: string | null };
type Linha = Fatura & { cliente: { id: string; nome: string }; notas: Nota[] };

/** nfse: a Central tem certificado para NFS-e (sem ele, não mostra o botão de emitir). */
export default function TabelaFaturas({ faturas, volta, semCliente, nfse }: { faturas: Linha[]; volta: string; semCliente?: boolean; nfse?: boolean }) {
  const hoje = diaSP();
  const botao = (f: Linha, acao: string, rotulo: string, notaId?: string) => (
    <form action={acaoFatura} className="inline">
      <input type="hidden" name="id" value={f.id} />{notaId && <input type="hidden" name="notaId" value={notaId} />}<input type="hidden" name="acao" value={acao} /><input type="hidden" name="volta" value={volta} />
      <button className="mr-1 mb-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[12px] hover:bg-slate-50">{rotulo}</button>
    </form>
  );
  return (
    <div className="overflow-x-auto">
      <table className="tabela">
        <thead><tr>{!semCliente && <th>Cliente</th>}<th>Mês</th><th>Vencimento</th><th className="text-right">Valor</th><th>Situação</th><th>Boleto</th><th>NFS-e</th><th>Ações</th></tr></thead>
        <tbody>
          {faturas.length === 0 && <tr><td colSpan={8} className="text-slate-500">Nenhuma mensalidade.</td></tr>}
          {faturas.map((f) => {
            const vencida = f.situacao === "ABERTA" && f.vencimento < hoje;
            const nota = f.notas.find((n) => n.situacao === "AUTORIZADA") ?? f.notas.find((n) => n.situacao === "CANCELADA");
            const recusada = !nota ? f.notas.find((n) => n.situacao === "REJEITADA") : undefined;
            return (
              <tr key={f.id}>
                {!semCliente && <td><Link className="sublinhado" href={`/clientes/${f.cliente.id}?aba=faturas`}>{f.cliente.nome}</Link></td>}
                <td>{f.competencia.slice(5)}/{f.competencia.slice(0, 4)}</td>
                <td className={vencida ? "font-semibold text-red-700" : ""}>{dataBR(f.vencimento)}</td>
                <td className="text-right">{moeda(f.valor as unknown as number)}</td>
                <td><Pilula valor={f.situacao} />{f.pagaEm && <div className="text-[12px] text-slate-500">{dataBR(f.pagaEm)} · {f.formaPagamento?.toLowerCase()}</div>}</td>
                <td className="text-[12px]">
                  {f.boletoSituacao ? <span>{f.boletoSituacao.replaceAll("_", " ").toLowerCase()}</span> : "—"}
                  {f.boletoErro && <div className="max-w-xs text-red-700">{f.boletoErro}</div>}
                  {f.emailEnviadoEm && <div className="text-slate-500">e-mail enviado</div>}
                </td>
                <td className="text-[12px]">
                  {nota ? (
                    <>
                      <span className={nota.situacao === "CANCELADA" ? "text-slate-500 line-through" : "font-semibold text-emerald-700"}>{nota.numeroNfse ? `nº ${nota.numeroNfse}` : `DPS ${nota.serie}/${nota.numero}`}</span>
                      {nota.situacao === "CANCELADA" && <span className="text-slate-500"> cancelada</span>}
                      {nota.chave && <div><a className="sublinhado" href={`/api/nfse/${nota.id}/pdf`} target="_blank">PDF</a> · <a className="sublinhado" href={`/api/nfse/${nota.id}/xml`}>XML</a></div>}
                      {nota.emailEm && <div className="text-slate-500">e-mail enviado</div>}
                    </>
                  ) : f.nfseMsg || recusada ? <div className="max-w-xs text-red-700">{f.nfseMsg ?? recusada?.motivo}</div> : "—"}
                </td>
                <td className="whitespace-nowrap">
                  {nfse && f.situacao !== "CANCELADA" && !f.notas.some((n) => n.situacao === "AUTORIZADA") && botao(f, "nfse", f.nfseTentadaEm || recusada ? "Tentar NFS-e de novo" : "Emitir NFS-e")}
                  {nota?.situacao === "AUTORIZADA" && botao(f, "nfseEmail", "Reenviar NFS-e", nota.id)}
                  {nota?.situacao === "AUTORIZADA" && f.situacao === "CANCELADA" && botao(f, "nfseCancelar", "Cancelar NFS-e", nota.id)}
                  {f.situacao === "ABERTA" && (!f.codigoSolicitacao || ["ERRO", "CANCELADO", "EXPIRADO"].includes(f.boletoSituacao ?? "")) && botao(f, "emitir", "Emitir boleto")}
                  {f.situacao === "ABERTA" && f.codigoSolicitacao && botao(f, "consultar", "Consultar")}
                  {f.situacao === "ABERTA" && botao(f, "pagar", "Recebi por fora")}
                  {f.situacao === "ABERTA" && botao(f, "cancelar", "Cancelar")}
                  {f.situacao !== "ABERTA" && f.formaPagamento !== "BOLETO" && f.formaPagamento !== "PIX" && botao(f, "reabrir", "Reabrir")}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
