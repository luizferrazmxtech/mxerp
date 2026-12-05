"use client";

import Link from "@/components/Link";
import { useState } from "react";
import { useFormAcao } from "@/components/ui/useFormAcao";
import { copiarFiscalAcao, definirNcmAcao, type Res } from "@/app/fiscal/actions";
import type { ProdutoSemNcm, SugestaoFiscal } from "@/lib/fiscal/ncmSugestao";

const ORIGEM = ["nacional", "importado", "importado no mercado interno"];
const ncmFmt = (n: string) => n.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1.$2.$3");

/** Resumo dos dados fiscais que a sugestão copia. */
function resumo(s: SugestaoFiscal) {
  return [
    s.cest && `CEST ${s.cest}`,
    s.csosn ? `CSOSN ${s.csosn}` : s.cstIcms && `CST ${s.cstIcms}`,
    (s.cfopInterno || s.cfopExterno) && `CFOP ${[s.cfopInterno, s.cfopExterno].filter(Boolean).join("/")}`,
    s.aliquotaIcms != null && s.aliquotaIcms > 0 && `ICMS ${s.aliquotaIcms.toLocaleString("pt-BR")}%`,
    `origem ${s.origem} (${ORIGEM[s.origem] ?? "importado"})`,
  ].filter(Boolean).join(" · ");
}

function FormAcao({ acao, campos, children, aoTerminar, className }: {
  acao: (e: Res, f: FormData) => Promise<Res>; campos: Record<string, string>; children: (pendente: boolean) => React.ReactNode;
  aoTerminar: (r: NonNullable<Res>) => void; className?: string;
}) {
  // o aviso de "feito" sobe para a lista antes de a tela recarregar (a linha some quando o produto fica certo)
  const [estado, , pendente, form] = useFormAcao<Res>(async (e, f) => {
    const r = await acao(e, f);
    if (r?.ok) aoTerminar(r);
    return r;
  }, null);
  return (
    <form {...form} className={className}>
      {Object.entries(campos).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children(pendente)}
      {estado && !estado.ok && <p className="w-full text-xs text-red-700">{estado.mensagem}</p>}
    </form>
  );
}

/**
 * Aba Notas fiscais: produtos da venda/OS sem NCM válido, com link para o cadastro (já na aba Fiscal, voltando para cá)
 * e sugestões de NCM e dados fiscais copiados de produtos parecidos do cadastro, em um clique.
 */
export default function ProdutosSemNcm({ produtos, documento, podeEditar }: { produtos: ProdutoSemNcm[]; documento: string; podeEditar: boolean }) {
  const [feitos, setFeitos] = useState<string[]>([]);
  const terminou = (r: NonNullable<Res>) => setFeitos((f) => (f.includes(r.mensagem) ? f : [...f, r.mensagem]));
  const voltar = `${documento}?aba=notas`;
  const editar = (id: string) => `/produtos/${id}/editar?${new URLSearchParams({ aba: "fiscal", voltar })}`;
  if (!produtos.length && !feitos.length) return null;
  return (
    <div className="mb-3 space-y-2">
      {feitos.map((m) => <p key={m} className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{m}</p>)}
      {produtos.length > 0 && (
        <div className="rounded border border-amber-300 bg-amber-50 p-3 text-sm">
          <p className="mb-2 font-medium text-amber-900">
            {produtos.length === 1 ? "1 produto está sem NCM válido e impede a nota." : `${produtos.length} produtos estão sem NCM válido e impedem a nota.`}
            {!podeEditar && " Peça a quem cadastra produtos para corrigir."}
          </p>
          <ul className="space-y-3">
            {produtos.map((p) => (
              <li key={p.id} className="rounded border border-amber-200 bg-white p-3">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  {podeEditar
                    ? <Link href={editar(p.id)} className="font-medium text-marca hover:underline">{p.codigo} · {p.nome}</Link>
                    : <span className="font-medium">{p.codigo} · {p.nome}</span>}
                  <span className="text-xs text-slate-500">{p.ncm ? `NCM atual "${p.ncm}" inválido` : "sem NCM"}</span>
                  {podeEditar && <Link href={editar(p.id)} className="ml-auto text-xs text-marca hover:underline">Editar produto</Link>}
                </div>
                {podeEditar && (
                  <>
                    {p.sugestoes.length > 0 ? (
                      <div className="mt-2 space-y-1">
                        <p className="text-xs text-slate-500">Sugestões pelos produtos com descrição parecida (copia o NCM e os dados fiscais):</p>
                        {p.sugestoes.map((s) => (
                          <FormAcao key={s.produtoId} acao={copiarFiscalAcao} campos={{ produtoId: p.id, deId: s.produtoId, documento }} aoTerminar={terminou}
                            className="flex flex-wrap items-center gap-2 rounded bg-slate-50 px-2 py-1">
                            {(pendente) => (
                              <>
                                <button className="btn-sec !py-1 text-xs" disabled={pendente}>{pendente ? "Aguarde…" : "Usar"}</button>
                                <span><b>NCM {ncmFmt(s.ncm)}</b>{s.usadoEm > 1 && <span className="text-xs text-slate-500"> (em {s.usadoEm} produtos parecidos)</span>}</span>
                                <span className="text-xs text-slate-600">
                                  de <Link href={`/produtos/${s.produtoId}`} target="_blank" className="hover:underline">{s.codigo} · {s.nome}</Link> · {Math.round(s.parecido * 100)}% parecido
                                </span>
                                <span className="w-full text-xs text-slate-500">{resumo(s)}</span>
                              </>
                            )}
                          </FormAcao>
                        ))}
                      </div>
                    ) : <p className="mt-2 text-xs text-slate-500">Nenhum produto com descrição parecida tem NCM cadastrado.</p>}
                    <FormAcao acao={definirNcmAcao} campos={{ produtoId: p.id, documento }} aoTerminar={terminou} className="mt-2 flex flex-wrap items-center gap-2">
                      {(pendente) => (
                        <>
                          <span className="text-xs text-slate-500">Ou digite o NCM:</span>
                          <input name="ncm" className="campo !w-32 !py-1 text-sm" placeholder="0000.00.00" inputMode="numeric" required />
                          <button className="btn-sec !py-1 text-xs" disabled={pendente}>{pendente ? "Aguarde…" : "Gravar NCM"}</button>
                        </>
                      )}
                    </FormAcao>
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
