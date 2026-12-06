import Link from "@/components/Link";
import { prisma } from "@/lib/db";
import { exigirUsuario } from "@/lib/auth/atual";
import { cor } from "@/lib/orcamentos/tipos";
import { rotuloPrioridade } from "@/lib/os/tipos";
import { contarOsDoTecnico, ehGerencia, osDoTecnico } from "@/lib/os/tecnico";
import Icone from "@/components/Icone";
import SeletorTecnico from "@/components/tecnico/SeletorTecnico";

export const dynamic = "force-dynamic";
export const metadata = { title: "Minhas OS" };

const URGENTE = new Set(["URGENTE", "MUITO_URGENTE"]);
const dia = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit" });

const POR_VEZ = 50;

/** Tela do técnico (celular/tablet): as OS em que ele é técnico ou que são da equipe dele. */
export default async function MinhasOs({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const u = await exigirUsuario();
  const gerencia = ehGerencia(u);
  // 50 por vez ("Mostrar mais" traz outras 50): com 200 cartões de uma vez a tela pesava 500 KB no celular
  const quantas = Math.min(1000, Math.max(POR_VEZ, Number(sp.n) || POR_VEZ));
  const filtros = { tecnicoId: sp.tec, todas: sp.ver === "todas", q: sp.q, cliente: sp.cli, antigas: sp.ordem === "antigas" };
  const [lista, total, tecnicos] = await Promise.all([
    osDoTecnico(u, { ...filtros, limite: quantas }),
    contarOsDoTecnico(u, filtros),
    gerencia ? prisma.usuario.findMany({ where: { ativo: true, OR: [{ tecnico: true }, { papel: "TECNICO" }] }, select: { id: true, nome: true }, orderBy: { nome: "asc" } }) : [],
  ]);
  const link = (m: Record<string, string | undefined>) => {
    const p = new URLSearchParams(Object.entries({ ...sp, ...m }).filter((x): x is [string, string] => !!x[1]));
    return `/tecnico${p.size ? `?${p}` : ""}`;
  };
  return (
    <div className="mx-auto max-w-3xl px-3 pb-24 pt-3">
      <div className="mb-3 flex items-center gap-2">
        <h1 className="flex items-center gap-2 text-[20px] font-semibold"><Icone nome="os" size={20} /> {gerencia && !sp.tec ? "OS em aberto" : "Minhas OS"}</h1>
        <span className="ml-auto text-[13px] text-slate-500">{total} OS</span>
      </div>

      <form className="mb-3 space-y-2" action="/tecnico">
        {sp.ver && <input type="hidden" name="ver" value={sp.ver} />}
        {sp.tec && <input type="hidden" name="tec" value={sp.tec} />}
        {sp.ordem && <input type="hidden" name="ordem" value={sp.ordem} />}
        <div className="relative">
          <Icone nome="pessoa" size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input name="cli" defaultValue={sp.cli} placeholder="Pesquisar por cliente (nome ou CPF/CNPJ)" className="campo h-11 pl-10 text-[15px]" inputMode="search" autoComplete="off" />
        </div>
        <div className="flex gap-2">
          <input name="q" defaultValue={sp.q} placeholder="Nº da OS ou equipamento" className="campo h-11 flex-1 text-[15px]" inputMode="search" />
          <button className="btn-marca h-11 px-4" aria-label="Buscar"><Icone nome="buscar" size={18} /> Buscar</button>
          {(sp.cli || sp.q) && <Link href={link({ cli: undefined, q: undefined, n: undefined })} className="btn h-11 px-3" aria-label="Limpar busca"><Icone nome="fechar" size={18} /></Link>}
        </div>
      </form>

      <div className="mb-3 flex flex-wrap gap-2">
        <div className="flex overflow-hidden rounded-md border bg-white text-[14px]">
          <Link href={link({ ver: undefined, n: undefined })} className={`px-4 py-2 ${sp.ver !== "todas" ? "bg-topo text-white" : ""}`}>Em aberto</Link>
          <Link href={link({ ver: "todas", n: undefined })} className={`px-4 py-2 ${sp.ver === "todas" ? "bg-topo text-white" : ""}`}>Últimos 30 dias</Link>
        </div>
        <div className="flex overflow-hidden rounded-md border bg-white text-[14px]" title="Ordem pela data de entrada">
          <Link href={link({ ordem: undefined, n: undefined })} className={`px-3 py-2 ${sp.ordem !== "antigas" ? "bg-topo text-white" : ""}`}>Entrada: recentes</Link>
          <Link href={link({ ordem: "antigas", n: undefined })} className={`px-3 py-2 ${sp.ordem === "antigas" ? "bg-topo text-white" : ""}`}>antigas</Link>
        </div>
        {gerencia && <SeletorTecnico atual={sp.tec ?? ""} tecnicos={tecnicos} />}
        <Link href="/tecnico/estoque" className="ml-auto flex items-center gap-1 rounded-md border bg-white px-3 py-2 text-[14px]"><Icone nome="frete" size={16} /> Estoque do carro</Link>
      </div>

      <ul className="space-y-2">
        {lista.map((o) => {
          const itens = [...o.produtos, ...o.servicos];
          const feitos = itens.filter((i) => i.instalado).length;
          const c = cor(o.situacaoCfg?.cor ?? "cinza");
          const endereco = [o.cliente.logradouro && `${o.cliente.logradouro}${o.cliente.numero ? `, ${o.cliente.numero}` : ""}`, o.cliente.bairro, o.cliente.cidade].filter(Boolean).join(" · ");
          return (
            <li key={o.id}>
              <Link href={`/tecnico/${o.id}`} className={`block rounded-lg border bg-white p-3 shadow-sm active:bg-slate-50 ${o.prioridade && URGENTE.has(o.prioridade) ? "border-l-4 border-l-red-500" : ""}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <b className="text-[16px]">OS {o.numero}</b>
                  <span className={`pilula ${c.pilula}`}>{o.situacaoCfg?.nome ?? o.situacao}</span>
                  {o.prioridade && <span className={`text-[12px] ${URGENTE.has(o.prioridade) ? "font-semibold text-red-600" : "text-slate-500"}`}>{rotuloPrioridade(o.prioridade)}</span>}
                  <span className="ml-auto text-[12px] text-slate-500">Entrada {dia(o.entrada)}{o.previsao ? ` · prev. ${dia(o.previsao)}` : ""}</span>
                </div>
                <div className="mt-1 text-[15px] font-medium">{o.cliente.nome}</div>
                {endereco && <div className="text-[13px] text-slate-500">{endereco}</div>}
                {o.tipoAtendimento === "VISITA" && o.descricaoVisita && <div className="mt-1 line-clamp-2 text-[13px] text-slate-700"><span className="font-medium text-sky-700">Visita:</span> {o.descricaoVisita}</div>}
                {o.equipamentos.length > 0 && <div className="mt-1 text-[13px] text-slate-700">{o.equipamentos.map((e) => [e.equipamento, e.marca, e.modelo].filter(Boolean).join(" ")).join(" · ")}</div>}
                <div className="mt-2 flex items-center gap-2 text-[12px] text-slate-600">
                  {itens.length > 0 ? (
                    <>
                      <div className="h-1.5 flex-1 overflow-hidden rounded bg-slate-100"><div className="h-full bg-emerald-500" style={{ width: `${(feitos / itens.length) * 100}%` }} /></div>
                      <span>{feitos}/{itens.length} instalados</span>
                    </>
                  ) : <span>Sem itens lançados</span>}
                  {o.equipe && <span className="rounded bg-slate-100 px-1.5 py-0.5"><Icone nome="equipe" size={11} className="mr-1 inline" />{o.equipe.nome}</span>}
                </div>
              </Link>
            </li>
          );
        })}
        {total > lista.length && (
          <li className="pt-1 text-center">
            <div className="mb-2 text-[13px] text-slate-500">Mostrando {lista.length} de {total}</div>
            <Link href={link({ n: String(quantas + POR_VEZ) })} className="inline-block rounded-md border bg-white px-4 py-2 text-[14px]">Mostrar mais</Link>
          </li>
        )}
        {!lista.length && (
          <li className="rounded-lg border border-dashed bg-white p-6 text-center text-[14px] text-slate-500">
            {sp.q || sp.cli ? "Nenhuma OS encontrada." : "Nenhuma OS para você agora. As OS em que você for técnico ou da equipe aparecem aqui."}
          </li>
        )}
      </ul>
    </div>
  );
}
