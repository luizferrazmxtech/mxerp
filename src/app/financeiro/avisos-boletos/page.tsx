import Link from "@/components/Link";
import { prisma } from "@/lib/db";
import { MOTIVO_AVISO } from "@/lib/financeiro/boletos";
import { candidatasDoAviso } from "@/lib/financeiro/avisosBoleto";
import { resolverAvisosJaLancados } from "@/lib/financeiro/avisoJaLancado";
import { baixarBoletosDeForaAcao, buscarBoletosDeForaAcao, resolverAvisoBoletoAcao } from "@/lib/financeiro/acoes";
import { previaBoletosDeFora } from "@/lib/financeiro/boletoDeFora";
import { diaSP, somarDias } from "@/lib/datas";
import { brl, data } from "@/lib/ui/format";
import { Bloco, Pagina, Pilula } from "@/components/ui/Pagina";
import FormAcao from "@/components/financeiro/FormAcao";

export const dynamic = "force-dynamic";
export const metadata = { title: "Boletos pagos sem conta no sistema" };

const doc = (d: string | null) => !d ? "" : d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4");

/** A primeira candidata é do mesmo pagador e do mesmo valor: já vem escolhida (o botão ainda precisa ser clicado). */
const provavel = (a: { pagadorDocumento: string | null; valor: unknown; valorRecebido: unknown }, l?: { valor: unknown; pessoa: { documento: string | null } | null }) =>
  !!l && !!a.pagadorDocumento && l.pessoa?.documento === a.pagadorDocumento && Math.abs(Number(l.valor) - Number(a.valorRecebido ?? a.valor ?? 0)) <= 0.1;

export default async function AvisosBoletos() {
  // boleto de fora cujo recebimento já está lançado: encerra sozinho (aparece em "Resolvidos recentemente")
  await resolverAvisosJaLancados();
  const [pendentes, resolvidos, categorias] = await Promise.all([
    prisma.avisoBoleto.findMany({ where: { resolvidoEm: null }, orderBy: { pagoEm: "asc" }, include: { lancamento: { select: { id: true, descricao: true, pagoEm: true, valorPago: true } } } }),
    prisma.avisoBoleto.findMany({ where: { resolvidoEm: { not: null } }, orderBy: { resolvidoEm: "desc" }, take: 30, include: { lancamento: { select: { id: true, descricao: true } } } }),
    prisma.categoriaFinanceira.findMany({ where: { tipo: "RECEBER", ativa: true, NOT: { nome: "Transferência entre contas" } }, orderBy: [{ codigo: "asc" }, { nome: "asc" }] }),
  ]);
  const [candidatas, previa] = await Promise.all([Promise.all(pendentes.map((a) => candidatasDoAviso(a))), previaBoletosDeFora()]);
  const daPrevia = new Map(previa.map((x) => [x.avisoId, x]));
  const desde = somarDias(diaSP(), -45).toISOString().slice(0, 10);
  return (
    <Pagina titulo="Boletos pagos sem conta no sistema" icone="alerta" trilha={[{ rotulo: "Financeiro", href: "/financeiro" }, { rotulo: "Avisos de boletos" }]}>
      <p className="max-w-3xl text-[13px] text-slate-600">
        O dinheiro entrou no Inter, mas nenhuma conta a receber em aberto foi baixada: o boleto não foi gerado pelo MXERP, a conta foi
        excluída ou já estava paga por outro meio (possível pagamento em dobro). Para cada um, lance o recebimento, baixe a conta certa
        ou registre o que foi feito.
      </p>
      <Bloco icone="boleto" titulo="Boletos do sistema anterior (Gestão Click)"
        subtitulo="Boleto emitido fora do MXERP e pago no Inter: a parcela do mesmo cliente (CPF/CNPJ), valor e vencimento do boleto é baixada sozinha quando o pagamento chega. Para os que já tinham chegado, busque no Inter e confira a prévia.">
        <FormAcao acao={buscarBoletosDeForaAcao} className="flex flex-wrap items-end gap-2" botao="Buscar no Inter" pendenteRotulo="Buscando no Inter…" classeBotao="btn-sec" limpar={false}>
          <label className="block"><span className="rotulo">Pagos desde</span><input type="date" name="desde" defaultValue={desde} className="campo" /></label>
          <p className="basis-full text-[12px] text-slate-500">Só consulta: cria os avisos que faltavam e guarda o vencimento de cada boleto. Nada é baixado sem você confirmar abaixo.</p>
        </FormAcao>
        {previa.length > 0 ? (
          <FormAcao acao={baixarBoletosDeForaAcao} className="mt-4 space-y-2" botao="Baixar as contas marcadas" pendenteRotulo="Baixando…" limpar={false}>
            <div className="text-[13px] font-semibold">Prévia: {previa.length} pagamento{previa.length === 1 ? "" : "s"} com a conta em aberto identificada</div>
            <div className="overflow-x-auto">
              <table className="tabela">
                <thead><tr><th className="w-8"></th><th>Pago em</th><th>Pagador</th><th className="text-right">Valor pago</th><th>Boleto vence</th><th>Conta que será baixada</th><th>Por quê</th></tr></thead>
                <tbody>
                  {previa.map((x) => {
                    const a = pendentes.find((p) => p.id === x.avisoId)!;
                    return (
                      <tr key={x.avisoId}>
                        <td><input type="checkbox" name="par" value={`${x.avisoId}:${x.conta.id}`} defaultChecked={x.tipo === "certa"} /></td>
                        <td className="whitespace-nowrap">{a.pagoEm ? data(a.pagoEm) : "—"}</td>
                        <td>{a.pagadorNome ?? "—"}</td>
                        <td className="whitespace-nowrap text-right">{brl(Number(a.valorRecebido ?? a.valor ?? 0))}</td>
                        <td className="whitespace-nowrap">{a.vencimento ? data(a.vencimento) : "—"}</td>
                        <td><Link className="underline" href={`/financeiro/lancamentos/${x.conta.id}`}>{x.conta.descricao}</Link>
                          <div className="text-[12px] text-slate-500">vence {data(x.conta.vencimento)} · {brl(x.conta.valor)}{x.conta.boletosAtivos ? " · o boleto do MXERP desta parcela será cancelado" : ""}</div></td>
                        <td>{x.tipo === "certa" ? <Pilula rotulo="Certa" cor="border-emerald-300 bg-emerald-50 text-emerald-700" /> : <Pilula rotulo="Provável: confira" cor="border-amber-300 bg-amber-50 text-amber-800" />}
                          <div className="text-[12px] text-slate-500">{x.motivo}</div></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="text-[12px] text-slate-500">A conta é baixada na data do pagamento, na conta do Inter onde o dinheiro entrou; a linha do extrato passa a mostrar a conta na conciliação.</p>
          </FormAcao>
        ) : <p className="mt-3 text-[13px] text-slate-500">Nenhum pagamento pendente com a conta identificada.</p>}
      </Bloco>
      {!pendentes.length && <div className="cartao p-8 text-center text-slate-500">Nenhum boleto pago sem conta. Tudo certo.</div>}
      {pendentes.map((a, i) => (
        <Bloco key={a.id} icone="alerta"
          titulo={<><b>{brl(Number(a.valorRecebido ?? a.valor ?? 0))}</b> pago em {a.pagoEm ? data(a.pagoEm) : "—"}{a.pagadorNome ? <> por <b>{a.pagadorNome}</b></> : null}</>}
          subtitulo={`${MOTIVO_AVISO[a.motivo] ?? a.motivo} · ${a.pagadorDocumento ? `${doc(a.pagadorDocumento)} · ` : ""}nosso nº ${a.nossoNumero ?? "—"} · seu nº ${a.seuNumero ?? "—"}${a.vencimento ? ` · vencia ${data(a.vencimento)}` : ""}${a.origemRecebimento ? ` · via ${a.origemRecebimento}` : ""}`}>
          {a.motivo === "CONTA_JA_PAGA" && a.lancamento && (
            <p className="mb-3 rounded bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
              A conta <Link className="underline" href={`/financeiro?periodo=todos&q=${encodeURIComponent(a.lancamento.descricao)}`}>{a.lancamento.descricao}</Link> já
              estava baixada em {a.lancamento.pagoEm ? data(a.lancamento.pagoEm) : "—"} ({brl(Number(a.lancamento.valorPago ?? 0))}). Confira com o cliente se pagou duas vezes.
            </p>
          )}
          <div className="grid gap-4 lg:grid-cols-3">
            <FormAcao acao={resolverAvisoBoletoAcao} className="space-y-2" botao="Lançar recebimento" classeBotao="btn w-full">
              <input type="hidden" name="id" value={a.id} /><input type="hidden" name="como" value="lancar" />
              <div className="text-[13px] font-semibold">Lançar como recebimento</div>
              <label className="block"><span className="rotulo obrig">Categoria</span>
                <select name="categoriaId" required className="campo">{categorias.map((c) => <option key={c.id} value={c.id}>{c.codigo ? `${c.codigo} ` : ""}{c.nome}</option>)}</select></label>
              <label className="block"><span className="rotulo">Descrição</span><input name="descricao" className="campo" placeholder="Boleto pago pelo cliente" /></label>
            </FormAcao>
            <FormAcao acao={resolverAvisoBoletoAcao} className="space-y-2" botao="Baixar a conta escolhida" classeBotao="btn w-full">
              <input type="hidden" name="id" value={a.id} /><input type="hidden" name="como" value="baixar" />
              <div className="text-[13px] font-semibold">Baixar uma conta em aberto</div>
              <label className="block"><span className="rotulo obrig">Conta a receber</span>
                <select name="lancamentoId" required className="campo" defaultValue={daPrevia.get(a.id)?.conta.id ?? (provavel(a, candidatas[i][0]) ? candidatas[i][0].id : "")}>
                  <option value="">Escolha…</option>
                  {daPrevia.get(a.id) && !candidatas[i].some((l) => l.id === daPrevia.get(a.id)!.conta.id) && (() => { const c = daPrevia.get(a.id)!.conta; return <option value={c.id}>{data(c.vencimento)} · {brl(c.valor)} · {c.pessoa ?? "sem cliente"} · {c.descricao}</option>; })()}
                  {candidatas[i].map((l) => <option key={l.id} value={l.id}>{data(l.vencimento)} · {brl(Number(l.valor))} · {l.pessoa?.nome ?? "sem cliente"} · {l.descricao}</option>)}
                </select></label>
              {!candidatas[i].length && <p className="text-[12px] text-slate-500">Nenhuma conta em aberto do mesmo pagador ou de valor parecido.</p>}
            </FormAcao>
            <FormAcao acao={resolverAvisoBoletoAcao} className="space-y-2" botao="Encerrar aviso" classeBotao="btn-sec w-full">
              <input type="hidden" name="id" value={a.id} /><input type="hidden" name="como" value="encerrar" />
              <div className="text-[13px] font-semibold">Só registrar o que foi feito</div>
              <label className="block"><span className="rotulo obrig">Explicação</span><input name="explicacao" required minLength={5} className="campo" placeholder="ex.: valor devolvido ao cliente por Pix" /></label>
            </FormAcao>
          </div>
        </Bloco>
      ))}
      {resolvidos.length > 0 && (
        <div className="cartao overflow-x-auto">
          <div className="border-b px-4 py-2 text-[13px] font-semibold">Resolvidos recentemente</div>
          <table className="tabela">
            <thead><tr><th>Pago em</th><th>Pagador</th><th className="text-right">Valor</th><th>Motivo</th><th>Resolução</th><th>Por</th></tr></thead>
            <tbody>
              {resolvidos.map((a) => (
                <tr key={a.id}>
                  <td>{a.pagoEm ? data(a.pagoEm) : "—"}</td><td>{a.pagadorNome ?? "—"}</td><td className="text-right">{brl(Number(a.valorRecebido ?? a.valor ?? 0))}</td>
                  <td><Pilula rotulo={MOTIVO_AVISO[a.motivo]?.split(" (")[0] ?? a.motivo} cor="border-slate-300 bg-slate-50 text-slate-600" /></td>
                  <td>{a.lancamento ? <Link className="underline" href={`/financeiro/lancamentos/${a.lancamento.id}`}>{a.resolucao}</Link> : a.resolucao}</td><td>{a.resolvidoPor} · {a.resolvidoEm ? data(a.resolvidoEm) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Pagina>
  );
}
