import Link from "@/components/Link";
import { centrosDeCustoUsados } from "@/lib/documentos/centros";
import { prisma } from "@/lib/db";
import { usuarioAtual } from "@/lib/auth/atual";
import { pode } from "@/lib/auth/permissoesAcao";
import { cor } from "@/lib/orcamentos/tipos";
import { ordemOrdens, whereOrdens, type ParamsOs } from "@/lib/os/ordens";
import { buscarOrdens, carregarQuadro } from "@/lib/os/quadro";
import { avisoSituacaoOs, PRIORIDADES, TIPOS_ATENDIMENTO } from "@/lib/os/tipos";
import { alterarSituacaoOsAcao, excluirVariasOsAcao, juntarOsAcao, nfseDaOsAcao, situacaoOsEmMassaAcao } from "@/lib/os/acoes";
import { colunasVisiveis } from "@/lib/ui/colunas";
import { dataSP, horaSP, num2 } from "@/lib/ui/format";
import { Pagina } from "@/components/ui/Pagina";
import { LinkSuspenso, urlCom } from "@/components/ui/BarraLista";
import GerenciarColunas from "@/components/ui/GerenciarColunas";
import Paginacao, { Ordenar, lerPagina } from "@/components/ui/Paginacao";
import Suspenso from "@/components/ui/Suspenso";
import FormSelecao from "@/components/ui/FormSelecao";
import SeletorPeriodo from "@/components/ui/SeletorPeriodo";
import Icone from "@/components/Icone";
import BuscaPessoa from "@/components/orcamentos/BuscaPessoa";
import FormSituacao from "@/components/orcamentos/FormSituacao";
import TrocarVisualizacao from "@/components/os/TrocarVisualizacao";
import ResumoJuntar from "@/components/os/ResumoJuntar";
import MenuOs, { type DadosMenuOs } from "@/components/os/MenuOs";
import Resumo, { type Cartao } from "@/components/ui/Resumo";
import { brl } from "@/lib/ui/format";
import { rotuloNota } from "@/lib/fiscal/numeroNota";
import { podeAcessar } from "@/lib/auth/permissoes";
import { situacoesFinanceiras } from "@/lib/financeiro/situacaoDocumento";
import CelulaFinanceiro from "@/components/financeiro/CelulaFinanceiro";
import CelulaVencimentos from "@/components/financeiro/CelulaVencimentos";
import { empresaDosServicos } from "@/lib/os/faturamento";
import { linkNaEmpresa } from "@/lib/empresa/abrirNaEmpresa";
import { osComPecaEmFalta } from "@/lib/estoque/reservas";
import { pessoasDaBusca } from "@/lib/busca/pessoas";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ordens de serviços" };

const COLUNAS = [
  { chave: "numero", rotulo: "Nº" }, { chave: "nfse", rotulo: "NFS-e" }, { chave: "nfe", rotulo: "NF-e" }, { chave: "cliente", rotulo: "Cliente" }, { chave: "entrada", rotulo: "Entrada" }, { chave: "saida", rotulo: "Saída" }, { chave: "vencimento", rotulo: "Vencimento" },
  { chave: "equipamentos", rotulo: "Equipamento / visita" }, { chave: "situacao", rotulo: "Situação" }, { chave: "financeiro", rotulo: "Financeiro" }, { chave: "valor", rotulo: "Valor" }, { chave: "loja", rotulo: "Loja" },
];
/** Descrição da visita numa linha da lista (o texto inteiro fica no title). */
const resumoVisita = (t: string | null) => { const x = (t ?? "").replace(/\s+/g, " ").trim(); return x.length > 80 ? `${x.slice(0, 80)}…` : x; };
const ORDENS_KANBAN: [string, string][] = [["-numero", "Nº"], ["cliente", "Cliente"], ["-entrada", "Data de abertura"], ["-valor", "Valor total"], ["tecnico", "Responsável"]];

/** Gerenciar O.S. (padrão Gestão Click): lista ou kanban por situação. */
export default async function ListaOs({ searchParams }: { searchParams: Promise<ParamsOs> }) {
  const sp = await searchParams;
  const base = "/os";
  const u = await usuarioAtual();
  // cartões de resumo com totais são gerenciais (permissão "listas.resumo"; padrão: administrador e gerente)
  const verResumo = !!u && (await pode(u.papel, "listas.resumo"));
  const pref = u ? await prisma.configuracao.findUnique({ where: { chave: `os-visualizacao:${u.id}` } }) : null;
  const kanban = (sp.v ?? pref?.valor) === "kanban";
  const pessoas = await pessoasDaBusca(sp.q);
  let where = whereOrdens(sp, pessoas);
  if (sp.falta) {
    where = { AND: [where, { id: { in: await osComPecaEmFalta() } }] };
  }
  const { pagina, porPagina, skip, take } = lerPagina(sp);
  const situacoesP = prisma.situacaoOsConfig.findMany({ orderBy: { ordem: "asc" } });
  const [daPagina, quadroDados, soma, situacoes, empresas, usuarios, cliente, produto, servico] = await Promise.all([
    kanban ? null : buscarOrdens(where, ordemOrdens(sp.o), { skip, take }),
    // quadro: só as OS que viram cartão (src/lib/os/quadro.ts); "?col=" é a coluna aberta por "Mostrar todas"
    kanban ? situacoesP.then((situacoes) => carregarQuadro({ where, orderBy: ordemOrdens(sp.o), situacoes, filtrada: sp.s, aberta: sp.col })) : null,
    prisma.ordemServico.aggregate({ where, _sum: { total: true }, _count: true }), // quantidade e soma na mesma consulta
    situacoesP,
    prisma.empresa.findMany({ select: { id: true, nomeFantasia: true, razaoSocial: true } }),
    prisma.usuario.findMany({ where: { ativo: true }, select: { id: true, nome: true, papel: true, tecnico: true }, orderBy: { nome: "asc" } }),
    sp.cli ? prisma.pessoa.findUnique({ where: { id: sp.cli }, select: { id: true, nome: true } }) : null,
    sp.prod ? prisma.produto.findUnique({ where: { id: sp.prod }, select: { id: true, nome: true } }) : null,
    sp.serv ? prisma.servico.findUnique({ where: { id: sp.serv }, select: { id: true, nome: true } }) : null,
  ]);
  const total = soma._count;
  const lista = daPagina ?? quadroDados?.cartoes ?? [];
  const centros = await centrosDeCustoUsados("os");
  const visSalvas = colunasVisiveis(u?.preferencias, base, COLUNAS, ["numero", "nfse", "nfe", "cliente", "entrada", "saida", "vencimento", "situacao", "financeiro", "valor"], ["vencimento"]);
  // coluna NF-e (nova): quem já tinha a NFS-e na lista passa a ver a NF-e ao lado
  const vis = visSalvas.includes("nfse") && !visSalvas.includes("nfe") ? visSalvas.flatMap((c) => (c === "nfse" ? ["nfse", "nfe"] : [c])) : visSalvas;
  // NFS-e de cada OS e cartões de resumo do período (por situação, sem o filtro de situação)
  const [nfses, porSituacao, faltaTotal] = await Promise.all([
    // notas das OS listadas, de qualquer empresa do grupo (a NFS-e dos serviços pode ter saído pela VFX): cada
    // origemId exato é referência, então a consulta não fica presa à loja atual
    !kanban && lista.length ? prisma.notaFiscal.findMany({ where: { origemTipo: "OS", OR: lista.map((o) => ({ origemId: o.id })), modelo: { in: ["NFSE", "NFE"] }, status: { in: ["AUTORIZADA", "ASSINADA", "ENVIADA"] } }, orderBy: { createdAt: "asc" }, select: { id: true, origemId: true, modelo: true, numero: true, numeroNfse: true, empresaId: true } }) : [],
    prisma.ordemServico.groupBy({ by: ["situacao"], where: whereOrdens({ ...sp, s: undefined }, pessoas), _sum: { total: true }, _count: true }),
    // OS da empresa atual com peça em falta (a reserva não tem empresa: filtra pela OS)
    osComPecaEmFalta().then((ids) => prisma.ordemServico.findMany({ where: { id: { in: ids } }, select: { id: true } })),
  ]);
  // melhoria sobre o Gestão Click: mostra as OS com peça em falta (as mesmas do cartão "Peça em falta", sem outra consulta)
  const comFalta = new Set(faltaTotal.map((o) => o.id));
  const notasDe = (osId: string, modelo: string) => nfses.filter((n) => n.origemId === osId && n.modelo === modelo);
  const nomeEmpresa = new Map(empresas.map((e) => [e.id, e.nomeFantasia || e.razaoSocial]));
  const celulaNotas = (o: { id: string; empresaId: string | null }, modelo: string) => {
    const ns = notasDe(o.id, modelo);
    if (!ns.length) return <span className="text-slate-400">—</span>;
    return ns.map((n) => (
      <div key={n.id} className="whitespace-nowrap">
        <Link href={`/fiscal/${n.id}`} className="sublinhado">{rotuloNota(n)}</Link>
        {n.empresaId && nomeEmpresa.get(n.empresaId) && <span className={`ml-1 rounded border px-1 py-px text-[10px] font-semibold ${n.empresaId === o.empresaId ? "border-slate-300 text-slate-600" : "border-violet-300 bg-violet-50 text-violet-700"}`} title="Empresa que emitiu a nota">{nomeEmpresa.get(n.empresaId)}</span>}
      </div>
    ));
  };
  const grupo = (sits: string[]) => porSituacao.filter((g) => sits.includes(g.situacao)).reduce((a, g) => ({ n: a.n + g._count, v: a.v + Number(g._sum.total ?? 0) }), { n: 0, v: 0 });
  const tudo = grupo(porSituacao.map((g) => g.situacao));
  const abertas = grupo(["ABERTA", "EM_ANDAMENTO", "AGUARDANDO_PECA", "AGUARDANDO_APROVACAO"]);
  const feitas = grupo(["CONCLUIDA", "FATURADA"]);
  const canceladas = grupo(["CANCELADA", "DEVOLVIDA_SEM_REPARO"]);
  const pctOs = (x: number) => (tudo.v > 0 ? (x / tudo.v) * 100 : 0);
  const qtdOs = (n: number) => `${n} OS`;
  const tem = (c: string) => vis.includes(c);
  const financeiro = !kanban && (tem("financeiro") || tem("vencimento")) ? await situacoesFinanceiras("OS", lista.map((o) => o.id)) : new Map();
  const verFinanceiro = !!u && podeAcessar(u.papel, "/financeiro");
  const loja = () => { const e = empresas[0]; return e ? e.nomeFantasia || e.razaoSocial : ""; };
  const modo = sp.acao;
  const podeJuntar = !!u && (await pode(u.papel, "os.juntar"));
  const selecao = !kanban && (modo === "situacoes" || modo === "excluir" || modo === "imprimir" || modo === "nfse" || (modo === "juntar" && podeJuntar));
  const filtros = Object.fromEntries(Object.entries(sp).filter(([k, v]) => v && !["p", "pp", "acao", "busca", "o", "situacao"].includes(k)));
  const sem = urlCom(base, sp, { acao: undefined, situacao: undefined, marcar: undefined });
  const emSituacao = sp.situacao ? await prisma.ordemServico.findUnique({ where: { id: sp.situacao }, select: { id: true, numero: true, situacaoId: true } }) : null;
  const opcoesSit = situacoes.map((s) => ({ id: s.id, nome: s.nome, aviso: avisoSituacaoOs(s) }));
  const tecnicos = usuarios.filter((x) => x.tecnico || x.papel === "TECNICO");
  const obras = sp.busca === "1" || (modo === "juntar" && podeJuntar) ? (await prisma.ordemServico.findMany({ where: { obra: { not: null } }, distinct: ["obra"], select: { obra: true }, orderBy: { obra: "asc" }, take: 300 })).map((x) => x.obra!) : [];
  // filtro por obra: as OS da obra (todas as datas) e as contas a receber em aberto delas, para faturar a obra junta
  const daObra = sp.obra ? await prisma.ordemServico.findMany({ where: { obra: sp.obra, situacao: { notIn: ["CANCELADA", "DEVOLVIDA_SEM_REPARO"] } }, select: { id: true, total: true, clienteId: true }, take: 300 }) : [];
  const abertasObra = daObra.length ? await prisma.lancamento.aggregate({ where: { tipo: "RECEBER", pagoEm: null, OR: daObra.map((o) => ({ origemId: o.id })) }, _sum: { valor: true }, _count: true }) : null;
  const contasObra = (acao?: string) => urlCom("/financeiro", {}, { tipo: "RECEBER", periodo: "todos", f: "abertos", acao, doc: daObra.map((o) => o.id).join(",") });

  // contas a receber da OS no financeiro (as dos serviços faturados por outra empresa ficam na empresa deles)
  const financeiroDaOs = (id: string) => `/financeiro?tipo=RECEBER&periodo=todos&doc=${id}`;
  // o menu ⋮ é montado no navegador (src/components/os/MenuOs.tsx): daqui vão só os dados de cada OS
  const menuLinha = (o: (typeof lista)[number]) => {
    const outra = verFinanceiro ? empresaDosServicos(o) : null;
    const concluida = o.situacao === "CONCLUIDA" || o.situacao === "FATURADA";
    const dados: DadosMenuOs = {
      id: o.id, n: o.numero, tk: o.token, sit: urlCom(base, sp, { situacao: o.id }),
      ...(outra ? { serv: [linkNaEmpresa(outra, financeiroDaOs(o.id)), nomeEmpresa.get(outra) ?? "outra empresa"] as [string, string] } : {}),
      ...(concluida && Number(o.totalServicos) > 0 ? { nfse: true } : {}),
      ...(concluida && Number(o.totalProdutos) > 0 ? { nfe: true } : {}),
    };
    return <MenuOs o={dados} quadro={kanban} financeiro={verFinanceiro} />;
  };
  const pilula = (o: (typeof lista)[number]) => {
    const c = cor(o.situacaoCfg?.cor ?? "cinza");
    return <span className={`pilula ${c.pilula}`}>{o.situacaoCfg?.nome ?? o.situacao}</span>;
  };

  const tabela = (
    <div className="cartao overflow-x-auto">
      <table className="tabela">
        <thead><tr>
          {selecao && <th className="w-8"></th>}
          {tem("numero") && <Ordenar base={base} params={sp} campo="numero" className="w-20">Nº</Ordenar>}
          {tem("nfse") && <th className="w-28">NFS-e</th>}
          {tem("nfe") && <th className="w-28">NF-e</th>}
          {tem("cliente") && <Ordenar base={base} params={sp} campo="cliente">Cliente</Ordenar>}
          {tem("entrada") && <Ordenar base={base} params={sp} campo="entrada" className="w-28">Entrada</Ordenar>}
          {tem("saida") && <Ordenar base={base} params={sp} campo="saida" className="w-28">Saída</Ordenar>}
          {tem("vencimento") && <th className="w-32" title="Vencimento de cada parcela a receber">Vencimento</th>}
          {tem("equipamentos") && <th>Equipamento / visita</th>}
          {tem("situacao") && <Ordenar base={base} params={sp} campo="situacao" className="w-48">Situação</Ordenar>}
          {tem("financeiro") && <th className="w-40">Financeiro</th>}
          {tem("valor") && <Ordenar base={base} params={sp} campo="valor" className="w-32 text-right">Valor</Ordenar>}
          {tem("loja") && <th className="w-32">Loja</th>}
          <th className="w-28 text-right">Ações</th>
        </tr></thead>
        <tbody>
          {lista.map((o) => (
            <tr key={o.id}>
              {selecao && <td><input type="checkbox" name="ids" value={o.id} {...(modo === "juntar" ? { "data-valor": String(o.total), "data-produtos": String(o.totalProdutos), "data-servicos": String(o.totalServicos), "data-cliente": o.clienteId, "data-situacao": o.situacaoId ?? o.situacao, "data-obra": o.obra ?? "" } : {})} /></td>}
              {tem("numero") && <td>{o.numero}{o.juntadaEmId && <span className="block text-[10px] text-slate-500" title="OS juntada com outras numa OS nova">juntada</span>}</td>}
              {tem("nfse") && <td>{celulaNotas(o, "NFSE")}</td>}
              {tem("nfe") && <td>{celulaNotas(o, "NFE")}</td>}
              {tem("cliente") && <td><Link href={`/os/${o.id}`} className="uppercase sublinhado">{o.cliente.nome}</Link>{o.cliente.fantasia && o.cliente.fantasia !== o.cliente.nome && <i className="block text-[11px] uppercase text-slate-500">({o.cliente.fantasia})</i>}
                {o.obra && <Link href={urlCom(base, {}, { obra: o.obra })} className="mt-0.5 inline-block whitespace-nowrap rounded border border-amber-300 bg-amber-50 px-1.5 py-px text-[10px] font-semibold text-amber-800 hover:underline" title="Ver as OS desta obra">Obra: {o.obra}</Link>}</td>}
              {tem("entrada") && <td>{dataSP(o.entrada)}<div className="text-[11px] text-slate-400">{horaSP(o.entrada)}</div></td>}
              {tem("saida") && <td>{o.saida ? <>{dataSP(o.saida)}<div className="text-[11px] text-slate-400">{horaSP(o.saida)}</div></> : <span className="text-slate-400">—</span>}</td>}
              {tem("vencimento") && <td><CelulaVencimentos s={financeiro.get(o.id)} /></td>}
              {tem("equipamentos") && <td className="text-[12px]">{o.tipoAtendimento === "VISITA"
                ? <><span className="pilula mr-1 border-sky-300 bg-sky-50 text-sky-700">Visita</span><span className="text-slate-600" title={o.descricaoVisita ?? ""}>{resumoVisita(o.descricaoVisita)}</span></>
                : o.equipamentos.map((e) => e.equipamento).join(", ")}</td>}
              {tem("situacao") && <td><div className="flex flex-wrap gap-1">{pilula(o)}{comFalta.has(o.id) && <span className="pilula border-red-300 bg-red-50 text-red-700">Peça em falta</span>}</div></td>}
              {tem("financeiro") && <td><CelulaFinanceiro s={financeiro.get(o.id)} href={verFinanceiro ? financeiroDaOs(o.id) : undefined} /></td>}
              {tem("valor") && <td className="text-right">{num2(o.total)}</td>}
              {tem("loja") && <td className="text-[12px] uppercase">{loja()}</td>}
              <td><div className="flex justify-end gap-1">
                <Link href={`/os/${o.id}`} className="btn-icone" title="Visualizar"><Icone nome="ver" size={13} /></Link>
                <Link href={`/os/${o.id}/editar`} className="btn-icone" title="Editar"><Icone nome="editar" size={13} /></Link>
                {menuLinha(o)}
              </div></td>
            </tr>
          ))}
          {!lista.length && <tr><td colSpan={12} className="py-10 text-center text-slate-500">Nenhuma ordem de serviço no período.</td></tr>}
        </tbody>
        {lista.length > 0 && <tfoot><tr><td colSpan={12} className="text-right text-[12px] text-slate-600">Total das {total} OS: <b>R$ {num2(soma._sum.total)}</b></td></tr></tfoot>}
      </table>
      <Paginacao base={base} params={sp} total={total} pagina={pagina} porPagina={porPagina} />
    </div>
  );

  const quadro = (
    <div className="flex gap-3 overflow-x-auto pb-3">
      {(quadroDados?.colunas ?? []).map((s) => {
        const c = cor(s.cor);
        const ordens = lista.filter((o) => o.situacaoId === s.id);
        const todas = quadroDados?.totais.get(s.id) ?? { n: 0, valor: 0 };
        return (
          <div key={s.id} className="w-72 shrink-0 rounded-md border border-slate-200 bg-slate-50">
            <div className="flex items-center gap-2 border-b bg-white px-3 py-2 text-[12px]">
              <span className={`pilula ${c.pilula}`}>{s.nome}</span>
              <span className="text-slate-500">· {todas.n}</span>
              <span className="ml-auto font-semibold">R$ {num2(todas.valor)}</span>
            </div>
            <div className="max-h-[70vh] space-y-2 overflow-y-auto p-2">
              {ordens.map((o) => (
                <div key={o.id} className="rounded border border-slate-200 bg-white p-2.5 text-[12px] shadow-sm">
                  <div className="flex items-start gap-1">
                    <Link href={`/os/${o.id}`} className="font-semibold uppercase text-slate-800 hover:text-marca">{o.cliente.nome}</Link>
                    <span className="ml-auto">{menuLinha(o)}</span>
                  </div>
                  <div className="text-slate-500">OS #{o.numero} · {dataSP(o.entrada)}{o.tipoAtendimento === "VISITA" && <span className="pilula ml-1 border-sky-300 bg-sky-50 text-sky-700">Visita</span>}</div>
                  {o.tipoAtendimento === "VISITA" && o.descricaoVisita && <div className="mt-1 text-slate-600">{resumoVisita(o.descricaoVisita)}</div>}
                  <div className="mt-1 flex items-center gap-1 text-slate-600"><Icone nome="pessoa" size={12} /> {o.tecnico?.nome ?? "Sem técnico"}</div>
                  <div className="mt-1 flex items-center gap-1"><b>R$ {num2(o.total)}</b>{comFalta.has(o.id) && <span className="pilula ml-auto border-red-300 bg-red-50 text-red-700">Peça em falta</span>}</div>
                </div>
              ))}
              {!ordens.length && <p className="py-6 text-center text-slate-400">Nenhuma OS nesta situação</p>}
              {todas.n > ordens.length && (sp.col === s.id
                ? <p className="py-2 text-center text-[12px] text-slate-500">Mostrando {ordens.length} de {todas.n}. Use a busca ou a lista para ver as outras.</p>
                : <Link href={urlCom(base, sp, { col: s.id })} scroll={false} className="block rounded py-2 text-center text-[12px] font-medium text-marca hover:bg-white">Mostrar todas as {todas.n}</Link>)}
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <Pagina titulo="Ordens de serviços" icone="os" trilha={[{ rotulo: "Ordens de serviços", href: base }, { rotulo: "Listar" }]}>
      <div className="no-print mb-3 flex flex-wrap items-center gap-2">
        <Link href="/os/adicionar" className="btn"><Icone nome="mais" size={15} /> Adicionar</Link>
        <Suspenso classe="btn-sec" botao={<><Icone nome="ajustes" size={15} /> Mais ações <Icone nome="abaixo" size={13} /></>}>
          <LinkSuspenso href={urlCom(base, sp, { acao: "nfse", v: "lista" })} icone="notas">Gerar NFS-e</LinkSuspenso>
          <LinkSuspenso href={urlCom(base, sp, { acao: "imprimir", v: "lista" })} icone="imprimir">Imprimir</LinkSuspenso>
          <a data-baixar="a planilha" href={urlCom("/api/os/exportar", filtros, {})} className="flex items-center gap-2 px-3 py-[7px] hover:bg-slate-100"><Icone nome="exportar" size={15} /> Exportar</a>
          <LinkSuspenso href={urlCom(base, sp, { acao: "situacoes", v: "lista" })} icone="atualizar">Alterar situação</LinkSuspenso>
          {podeJuntar && <LinkSuspenso href={urlCom(base, sp, { acao: "juntar", v: "lista" })} icone="copiar">Juntar OS</LinkSuspenso>}
          <LinkSuspenso href={urlCom(base, sp, { acao: "excluir", v: "lista" })} icone="excluir">Excluir</LinkSuspenso>
          <LinkSuspenso href="/os/painel" icone="painel">Painel de OS</LinkSuspenso>
          <LinkSuspenso href={urlCom(base, {}, { periodo: "todos", falta: "1" })} icone="alerta">OS com peça em falta</LinkSuspenso>
        </Suspenso>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {kanban ? (
            <Suspenso classe="btn-sec" botao={<><Icone nome="lista" size={14} /> Ordenar por <Icone nome="abaixo" size={13} /></>}>
              {ORDENS_KANBAN.map(([o, r]) => <LinkSuspenso key={o} href={urlCom(base, sp, { o })}>{r}</LinkSuspenso>)}
            </Suspenso>
          ) : <GerenciarColunas lista={base} colunas={COLUNAS} visiveis={vis} />}
          <SeletorPeriodo base={base} params={sp} />
          <form action={base} className="flex">
            {Object.entries(sp).filter(([k, v]) => v && !["q", "p"].includes(k)).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
            <input name="q" defaultValue={sp.q} placeholder="Buscar por nº, cliente, equipamento ou visita" className="campo w-64 rounded-r-none" />
            <button className="btn rounded-l-none px-2.5" title="Buscar"><Icone nome="buscar" size={15} /></button>
          </form>
          <Link href={urlCom(base, sp, { busca: sp.busca === "1" ? undefined : "1" })} className={sp.busca === "1" ? "btn-sec" : "btn"} title="Busca avançada"><Icone nome="filtro" size={15} /></Link>
          <TrocarVisualizacao kanban={kanban} lista={urlCom(base, sp, { v: undefined })} />
        </div>
      </div>

      {sp.busca === "1" && (
        <form action={base} className="cartao no-print mb-3 p-4">
          <input type="hidden" name="busca" value="1" /><input type="hidden" name="periodo" value="todos" />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label><span className="rotulo">Loja</span><select name="loja" defaultValue={sp.loja ?? ""} className="campo"><option value="">Todas</option>{empresas.map((e) => <option key={e.id} value={e.id}>{e.nomeFantasia || e.razaoSocial}</option>)}</select></label>
            <label><span className="rotulo">Código</span><input name="codigo" defaultValue={sp.codigo} className="campo" /></label>
            <div><span className="rotulo">Data de entrada</span><div className="flex items-center gap-1"><input type="date" name="de" defaultValue={sp.de} className="campo" /> a <input type="date" name="ate" defaultValue={sp.ate} className="campo" /></div></div>
            <div><span className="rotulo">Data de saída</span><div className="flex items-center gap-1"><input type="date" name="sde" defaultValue={sp.sde} className="campo" /> a <input type="date" name="sate" defaultValue={sp.sate} className="campo" /></div></div>
            <div><span className="rotulo">Cliente</span><BuscaPessoa nome="cli" papel="cliente" inicial={cliente} /></div>
            <label><span className="rotulo">Situação</span><select name="s" defaultValue={sp.s ?? ""} className="campo"><option value="">Todos</option>{situacoes.map((s) => <option key={s.id} value={s.id}>{s.nome}</option>)}</select></label>
            <label><span className="rotulo">Prioridade</span><select name="pri" defaultValue={sp.pri ?? ""} className="campo"><option value="">Todos</option>{PRIORIDADES.map(([v, r]) => <option key={v} value={v}>{r}</option>)}</select></label>
            <label><span className="rotulo">Tipo de atendimento</span><select name="tipo" defaultValue={sp.tipo ?? ""} className="campo"><option value="">Todos</option>{TIPOS_ATENDIMENTO.map(([v, r]) => <option key={v} value={v}>{r}</option>)}</select></label>
            <label><span className="rotulo">Descrição da visita</span><input name="visita" defaultValue={sp.visita} className="campo" /></label>
            <label><span className="rotulo">Equipamento</span><input name="eq" defaultValue={sp.eq} className="campo" /></label>
            <label><span className="rotulo">Marca</span><input name="marca" defaultValue={sp.marca} className="campo" /></label>
            <label><span className="rotulo">Modelo</span><input name="modelo" defaultValue={sp.modelo} className="campo" /></label>
            <label><span className="rotulo">Série</span><input name="serie" defaultValue={sp.serie} className="campo" /></label>
            <div><span className="rotulo">Produto</span><BuscaPessoa nome="prod" papel="produto" inicial={produto} /></div>
            <div><span className="rotulo">Serviço</span><BuscaPessoa nome="serv" papel="servico" inicial={servico} /></div>
            <label><span className="rotulo">Vendedor</span><select name="vend" defaultValue={sp.vend ?? ""} className="campo"><option value="">Todos</option>{usuarios.map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}</select></label>
            <label><span className="rotulo">Técnico</span><select name="tec" defaultValue={sp.tec ?? ""} className="campo"><option value="">Todos</option>{(tecnicos.length ? tecnicos : usuarios).map((x) => <option key={x.id} value={x.id}>{x.nome}</option>)}</select></label>
            <label><span className="rotulo">Obra</span><input name="obra" list="obras-busca" defaultValue={sp.obra} className="campo" /><datalist id="obras-busca">{obras.map((x) => <option key={x} value={x} />)}</datalist></label>
            <label><span className="rotulo">Centro de custo</span><select name="cc" defaultValue={sp.cc ?? ""} className="campo"><option value="">Todos</option>{centros.map((c) => <option key={c}>{c}</option>)}</select></label>
          </div>
          <div className="mt-3 flex gap-2"><button className="btn"><Icone nome="buscar" size={14} /> Buscar</button><Link href={`${base}?busca=1`} className="btn-sec"><Icone nome="fechar" size={14} /> Limpar</Link></div>
        </form>
      )}

      <Resumo cartoes={([
        { rotulo: "Total do período", valor: brl(tudo.v), legenda: `${qtdOs(tudo.n)} no período`, icone: "os", cor: "tinta", pct: tudo.v > 0 ? 100 : 0, href: urlCom(base, sp, { s: undefined, falta: undefined, p: undefined }) },
        { rotulo: "Em aberto", valor: brl(abertas.v), legenda: `${qtdOs(abertas.n)} em andamento`, icone: "hoje", cor: "azul", pct: pctOs(abertas.v), href: urlCom(base, sp, { s: sp.s === "abertas" ? undefined : "abertas", p: undefined }), ativo: sp.s === "abertas" },
        { rotulo: "Concretizadas", valor: brl(feitas.v), legenda: `${qtdOs(feitas.n)} concluídas ou faturadas`, icone: "confirmado", cor: "verde", pct: pctOs(feitas.v) },
        { rotulo: "Canceladas", valor: brl(canceladas.v), legenda: `${qtdOs(canceladas.n)} canceladas ou devolvidas`, icone: "fechar", cor: "vermelho", pct: pctOs(canceladas.v) },
        { rotulo: "Peça em falta", valor: String(faltaTotal.length), legenda: "OS esperando peça (todas as datas)", icone: "alerta", cor: "amarelo", href: urlCom(base, {}, { periodo: "todos", falta: sp.falta ? undefined : "1" }), ativo: !!sp.falta },
      ] as Cartao[]).filter((c) => verResumo || c.rotulo === "Peça em falta")} />

      {sp.obra && (
        <div className="no-print mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-[13px] text-amber-900">
          <span><Icone nome="filtro" size={14} className="inline" /> Obra <b>{sp.obra}</b>: {daObra.length} OS{verResumo ? <> · {brl(daObra.reduce((s, o) => s + Number(o.total), 0))}</> : null}
            {abertasObra && abertasObra._count > 0 && <> · {abertasObra._count} conta(s) a receber em aberto{verResumo ? <> ({brl(Number(abertasObra._sum.valor ?? 0))})</> : null}</>}</span>
          {verFinanceiro && abertasObra && abertasObra._count > 0 && <>
            <Link href={contasObra()} className="font-semibold underline">Ver contas da obra</Link>
            {abertasObra._count > 1 && <Link href={contasObra("agrupar")} className="font-semibold underline" title="Marque as contas e junte num título só (um boleto para a obra)">Faturar a obra junta (agrupar contas)</Link>}
          </>}
          {new Set(daObra.map((o) => o.clienteId)).size > 1 && <span className="text-[12px]">As OS são de clientes diferentes: só dá para agrupar contas do mesmo cliente.</span>}
          <Link href={urlCom(base, sp, { obra: undefined, p: undefined })} className="ml-auto font-semibold underline">Ver todas as OS</Link>
        </div>
      )}

      {emSituacao && <FormSituacao id={emSituacao.id} numero={emSituacao.numero} atual={emSituacao.situacaoId ?? ""} situacoes={opcoesSit} voltar={sem} acao={alterarSituacaoOsAcao} rotulo="da OS" />}

      {kanban ? quadro : modo === "situacoes" ? (
        <FormSelecao acao={situacaoOsEmMassaAcao} titulo="Alterar situação" botao="Aplicar nos marcados" voltar={sem}
          campos={<select name="situacaoId" className="campo"><option value="">Escolha a situação</option>{opcoesSit.map((s) => <option key={s.id} value={s.id}>{s.nome} ({s.aviso})</option>)}</select>}>{tabela}</FormSelecao>
      ) : modo === "juntar" && podeJuntar ? (
        <FormSelecao acao={juntarOsAcao} titulo="Juntar OS" botao="Juntar marcadas" voltar={sem}
          confirmar="Juntar as OS marcadas numa OS nova? Equipamentos e itens vão para a nova (itens iguais somados, com as marcas e fotos do técnico), que fica na mesma situação; as marcadas são canceladas apontando para a nova."
          campos={<>
            <p className="col-span-full text-[12px] text-slate-600">Marque OS do <b>mesmo cliente</b> e na <b>mesma situação</b>. Não dá para juntar OS com nota autorizada, conta recebida ou conciliada ou boleto registrado. Use a busca pelo cliente para achar as OS dele.</p>
            <ResumoJuntar obras={obras} obraFiltro={sp.obra} marcar={sp.marcar === "1"} totalObra={sp.obra ? daObra.length : undefined}
              urlObra={`${urlCom(base, {}, { acao: "juntar", v: "lista", pp: "100", marcar: "1" })}&obra=`} />
          </>}>{tabela}</FormSelecao>
      ) : modo === "excluir" ? (
        <FormSelecao acao={excluirVariasOsAcao} perigo titulo="Excluir OS" botao="Excluir marcadas" voltar={sem} confirmar="Excluir as OS marcadas? As peças voltam ao estoque e as contas a receber em aberto são apagadas.">{tabela}</FormSelecao>
      ) : modo === "nfse" ? (
        <FormSelecao cada={nfseDaOsAcao} unidade="notas" resumo="{ok} NFS-e autorizada(s)." titulo="Gerar NFS-e" botao="Emitir NFS-e das marcadas" voltar={sem} confirmar="Emitir a NFS-e das OS marcadas?">{tabela}</FormSelecao>
      ) : modo === "imprimir" ? (
        <form action="/os/imprimir" target="_blank">
          <div className="mb-2 flex flex-wrap items-center gap-3 rounded border border-sky-200 bg-sky-50 px-3 py-2 text-[13px]">
            <b>Imprimir</b> Marque as OS e clique em imprimir.
            <span className="ml-auto flex gap-2"><Link href={sem} className="btn-sec py-1">Cancelar</Link><button className="btn py-1">Imprimir</button></span>
          </div>
          {tabela}
        </form>
      ) : tabela}
    </Pagina>
  );
}
