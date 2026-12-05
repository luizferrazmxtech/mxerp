import Link from "@/components/Link";
import type { Prisma, SituacaoContrato } from "@prisma/client";
import { prisma } from "@/lib/db";
import { processarAgoraAcao, tentarDeNovoAcao, tentarEnvioDeNovoAcao, tentarNotaDeNovoAcao } from "@/lib/contratos/acoes";
import { errosDosContratos, type ErroContrato } from "@/lib/contratos/erros";
import { SITUACOES_CONTRATO, rotuloPeriodicidade, situacaoContrato, type PeriodicidadeContrato } from "@/lib/contratos/tipos";
import { cor } from "@/lib/orcamentos/tipos";
import { Pagina } from "@/components/ui/Pagina";
import BotaoResultado from "@/components/contratos/BotaoResultado";
import Icone from "@/components/Icone";
import { cadaPalavra, contem, numeroPalavra } from "@/lib/busca/palavras";
import Resumo from "@/components/ui/Resumo";

export const dynamic = "force-dynamic";
export const metadata = { title: "Contratos" };

const brl = (v: unknown) => Number(v ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dataUtc = (d: Date | null) => (d ? d.toLocaleDateString("pt-BR", { timeZone: "UTC" }) : "");

export default async function Contratos({ searchParams }: { searchParams: Promise<{ s?: string; q?: string }> }) {
  const sp = await searchParams;
  const soErro = sp.s === "erro";
  const erros = await errosDosContratos(); // só os contratos da empresa atual
  const filtro = sp.s === "todos" || soErro ? null : SITUACOES_CONTRATO.some((x) => x.valor === sp.s) ? (sp.s as SituacaoContrato) : "ATIVO";
  const q = sp.q?.trim();
  const where: Prisma.ContratoWhereInput = {
    ...(filtro ? { situacao: filtro } : {}),
    ...(soErro ? { id: { in: [...erros.keys()] } } : {}),
    // cada palavra em qualquer ordem: nº, cliente (nome, fantasia, CPF/CNPJ) ou serviço do contrato
    AND: cadaPalavra(q, (p): Prisma.ContratoWhereInput[] => {
      const n = numeroPalavra(p), d = p.replace(/\D/g, "");
      return [...(n ? [{ numero: n }] : []), { cliente: { nome: contem(p) } }, { cliente: { fantasia: contem(p) } },
        ...(d.length >= 3 ? [{ cliente: { documento: { contains: d } } }] : []), { servicos: { some: { servico: { nome: contem(p) } } } }];
    }),
  };
  const [lista, contagem] = await Promise.all([
    prisma.contrato.findMany({ where, orderBy: [{ proximoVencimento: "asc" }, { numero: "asc" }], take: 500, include: { cliente: { select: { nome: true } }, servicos: { orderBy: { ordem: "asc" }, include: { servico: { select: { nome: true } } } } } }),
    prisma.contrato.groupBy({ by: ["situacao"], _count: true }),
  ]);
  const comErro = erros.size;
  const cobrancasErro = [...erros.values()].reduce((a, l) => a + l.length, 0);
  const atual = soErro ? "erro" : filtro ?? "todos";
  const qtd = (s: string) => contagem.find((c) => c.situacao === s)?._count ?? 0;
  const totalC = contagem.reduce((a, c) => a + c._count, 0);
  const mensal = lista.filter((c) => c.situacao === "ATIVO").reduce((s, c) => s + Number(c.total) / ({ MENSAL: 1, TRIMESTRAL: 3, SEMESTRAL: 6, ANUAL: 12 }[c.periodicidade] ?? 1), 0);
  const aba = (s: string, rotulo: string, n?: number) => (
    <Link href={`/contratos?s=${s}${q ? `&q=${encodeURIComponent(q)}` : ""}`} className={`aba ${atual === s ? "aba-ativa" : ""} ${s === "erro" && atual !== s ? "text-red-700" : ""}`}>{rotulo}{n != null ? ` (${n})` : ""}</Link>
  );

  return (
    <Pagina titulo="Contratos" icone="contratos" trilha={[{ rotulo: "Contratos" }]}
      acoes={<div className="flex flex-wrap items-center gap-2">
        <Link href="/contratos/adicionar" className="btn-verde"><Icone nome="mais" size={15} /> Adicionar</Link>
        <BotaoResultado acao={processarAgoraAcao} icone="atualizar">Processar agora</BotaoResultado>
      </div>}>
      {comErro > 0 && !soErro && (
        <Link href="/contratos?s=erro" className="mb-3 flex items-center gap-2 rounded border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-800 hover:bg-red-100">
          <Icone nome="alerta" size={15} />
          <span>{cobrancasErro === 1 ? "Uma cobrança precisa" : `${cobrancasErro} cobranças precisam`} de atenção em {comErro === 1 ? "um contrato" : `${comErro} contratos`} (venda, envio da cobrança ou NFS-e com erro).</span>
          <b className="ml-auto whitespace-nowrap underline">Ver quais</b>
        </Link>
      )}
      <Resumo cartoes={[
        { rotulo: "Ativos", valor: String(qtd("ATIVO")), legenda: "contratos gerando cobrança", icone: "contratos", cor: "verde", pct: totalC ? (qtd("ATIVO") / totalC) * 100 : 0, href: "/contratos?s=ATIVO", ativo: filtro === "ATIVO" },
        { rotulo: "Receita mensal", valor: brl(mensal), legenda: filtro === "ATIVO" && !q ? "dos contratos ativos" : "dos ativos listados", icone: "dinheiro", cor: "tinta" },
        { rotulo: "Em aberto", valor: String(qtd("EM_ABERTO")), legenda: "aguardando início", icone: "hoje", cor: "azul", pct: totalC ? (qtd("EM_ABERTO") / totalC) * 100 : 0, href: "/contratos?s=EM_ABERTO", ativo: filtro === "EM_ABERTO" },
        { rotulo: "Pausados", valor: String(qtd("PAUSADO")), legenda: "sem cobrança no momento", icone: "relogio", cor: "amarelo", pct: totalC ? (qtd("PAUSADO") / totalC) * 100 : 0, href: "/contratos?s=PAUSADO", ativo: filtro === "PAUSADO" },
        { rotulo: "Com erro", valor: String(comErro), legenda: comErro ? "clique para ver quais e o motivo" : "nenhuma cobrança com erro", icone: "atrasado", cor: "vermelho", href: "/contratos?s=erro", ativo: soErro },
      ]} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <nav className="flex flex-wrap gap-1">
          {aba("ATIVO", "Ativos", qtd("ATIVO"))}{aba("EM_ABERTO", "Em aberto", qtd("EM_ABERTO"))}{aba("PAUSADO", "Pausados", qtd("PAUSADO"))}
          {aba("FINALIZADO", "Finalizados", qtd("FINALIZADO"))}{aba("CANCELADO", "Cancelados", qtd("CANCELADO"))}{aba("todos", "Todos")}{(comErro > 0 || soErro) && aba("erro", "Com erro", comErro)}
        </nav>
        <form className="ml-auto flex gap-1">
          {sp.s && <input type="hidden" name="s" value={sp.s} />}
          <input name="q" defaultValue={q} placeholder="Cliente, CNPJ ou nº" className="campo w-56" />
          <button className="btn-sec"><Icone nome="buscar" size={14} /></button>
        </form>
      </div>
      <div className="cartao overflow-x-auto">
        <table className="tabela">
          <thead><tr>
            <th className="w-16">Nº</th><th>Cliente</th><th>Serviços</th><th>Periodicidade</th><th className="text-center">Dia</th><th>Próximo venc.</th><th className="text-right">Valor</th><th>Automático</th><th>Situação</th>
          </tr></thead>
          <tbody>
            {lista.map((c) => {
              const s = situacaoContrato(c.situacao); const k = cor(s.cor);
              const errs = erros.get(c.id);
              return (
                <tr key={c.id} className={errs ? "bg-red-50/70" : ""}>
                  <td><Link href={`/contratos/${c.id}`} className="text-marca hover:underline">{c.numero}</Link></td>
                  <td>
                    <Link href={`/contratos/${c.id}`} className="hover:underline">{c.cliente.nome}</Link>
                    {errs?.map((x) => <LinhaErro key={`${x.cobrancaId}-${x.tipo}`} e={x} />)}
                  </td>
                  <td className="text-[12px] text-slate-600">{c.servicos.map((x) => x.servico.nome).join(", ")}</td>
                  <td>{rotuloPeriodicidade(c.periodicidade as PeriodicidadeContrato)}</td>
                  <td className="text-center">{c.diaVencimento}</td>
                  <td>{["ATIVO", "EM_ABERTO", "PAUSADO"].includes(c.situacao) ? dataUtc(c.proximoVencimento) : "—"}</td>
                  <td className="text-right font-semibold">{brl(c.total)}</td>
                  <td className="text-[11px] text-slate-600">
                    {c.diasAntecedencia} dias antes{c.enviarBoleto ? " · e-mail" : ""}{c.diasLembrete != null ? ` · lembrete ${c.diasLembrete}d` : ""}{c.emitirNota ? " · NFS-e" : ""}
                  </td>
                  <td><span className={`pilula ${k.pilula}`}>{s.rotulo}</span></td>
                </tr>
              );
            })}
            {!lista.length && (
              <tr><td colSpan={9} className="py-10 text-center text-slate-500">
                {soErro ? "Nenhum contrato com erro: todas as cobranças estão em dia." : <>Nenhum contrato {filtro ? "nesta situação" : ""}. Cadastre os clientes que pagam um valor fixo (ex.: manutenção de TI mensal): o sistema gera a venda, o boleto e manda a cobrança sozinho.</>}
              </td></tr>
            )}
          </tbody>
        </table>
        <div className="flex flex-wrap gap-4 border-t border-slate-200 px-3 py-2.5 text-[12px] text-slate-600">
          <span>Registros <span className="mx-1 text-slate-300">|</span> <b>{lista.length}</b></span>
          {mensal > 0 && <span>Receita recorrente (contratos ativos da lista, por mês): <b>{brl(mensal)}</b></span>}
        </div>
      </div>
    </Pagina>
  );
}

const ACAO_ERRO = { VENDA: tentarDeNovoAcao, ENVIO: tentarEnvioDeNovoAcao, NFSE: tentarNotaDeNovoAcao };

/** Motivo do erro da cobrança, na linha do contrato, com o "Tentar de novo". */
function LinhaErro({ e }: { e: ErroContrato }) {
  return (
    <div className="mt-1.5 rounded border border-red-200 bg-white px-2 py-1 text-[12px]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="inline-flex items-center gap-1 font-semibold text-red-700"><Icone nome="alerta" size={13} /> {e.motivo}</span>
        <span className="text-slate-500">cobrança {e.referencia}</span>
        <span className="ml-auto"><BotaoResultado acao={ACAO_ERRO[e.tipo].bind(null, e.cobrancaId)} icone="atualizar" className="btn-sec !py-0.5 text-[11px]">Tentar de novo</BotaoResultado></span>
      </div>
      {e.detalhe && e.detalhe !== e.motivo && <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-600" title={e.detalhe}>{e.detalhe}</p>}
    </div>
  );
}
