import Link from "@/components/Link";
import { redirect } from "next/navigation";
import { usuarioAtual } from "@/lib/auth/atual";
import { pode } from "@/lib/auth/permissoesAcao";
import { lojaAtual } from "@/lib/empresa/atual";
import { listarVeiculos, type LinhaVeiculo, type SituacaoVeiculo } from "@/lib/veiculos/lista";
import { CAMBIOS, COMBUSTIVEIS, CONDICOES, SEGMENTO_VEICULOS, TIPOS_VEICULO, nomeCambio, nomeCombustivel, placaFmt } from "@/lib/veiculos/tipos";
import { brl, dataSP } from "@/lib/ui/format";
import { Pagina } from "@/components/ui/Pagina";
import BarraCadastro from "@/components/ui/BarraCadastro";
import { urlCom } from "@/components/ui/BarraLista";
import Paginacao, { POR_PAGINA, paginar } from "@/components/ui/Paginacao";
import Suspenso from "@/components/ui/Suspenso";
import LinkSuspenso from "@/components/ui/LinkSuspenso";
import Resumo from "@/components/ui/Resumo";
import MenuProduto from "@/components/itens/MenuProduto";
import Icone from "@/components/Icone";

export const dynamic = "force-dynamic";
export const metadata = { title: "Veículos" };

const SIT: Record<SituacaoVeiculo, { rotulo: string; classe: string }> = {
  estoque: { rotulo: "Disponível", classe: "border-emerald-300 bg-emerald-50 text-emerald-700" },
  reservado: { rotulo: "Reservado", classe: "border-amber-300 bg-amber-50 text-amber-700" },
  vendido: { rotulo: "Vendido", classe: "border-slate-300 bg-slate-100 text-slate-600" },
  sem: { rotulo: "Sem estoque", classe: "border-red-300 bg-red-50 text-red-700" },
};
const POR_PAGINA_CARDS = [24, 48, 96];
const ORDENS = [
  { valor: "recentes", nome: "Entrada mais recente" }, { valor: "antigos", nome: "Mais tempo no pátio" },
  { valor: "preco", nome: "Menor preço" }, { valor: "-preco", nome: "Maior preço" },
  { valor: "ano", nome: "Mais novos (ano)" }, { valor: "km", nome: "Menor km" }, { valor: "nome", nome: "Nome" },
];

const ano = (l: LinhaVeiculo) => (l.anoFabricacao && l.anoModelo ? `${l.anoFabricacao}/${l.anoModelo}` : String(l.anoModelo ?? l.anoFabricacao ?? "—"));
const km = (l: LinhaVeiculo) => (l.km == null ? "—" : `${l.km.toLocaleString("pt-BR")} km`);
const titulo = (l: LinhaVeiculo) => [l.marca, l.modelo].filter(Boolean).join(" ") || l.nome;

function Selo({ s }: { s: SituacaoVeiculo }) {
  return <span className={`inline-block rounded border px-1.5 py-px text-[11px] font-semibold ${SIT[s].classe}`}>{SIT[s].rotulo}</span>;
}

function Foto({ l, classe }: { l: LinhaVeiculo; classe: string }) {
  return l.foto
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={`/api/cadastros/anexo/${l.foto}`} alt={l.nome} loading="lazy" className={`${classe} object-cover`} />
    : <div className={`${classe} flex items-center justify-center bg-slate-100 text-slate-300`}><Icone nome="veiculo" size={40} /></div>;
}

/** Preço do card: à vista em destaque e, quando a loja tem tabela parcelada com outro valor, o parcelado embaixo. */
function Precos({ l }: { l: LinhaVeiculo }) {
  const dois = l.parcelado != null && l.parcelado !== l.avista;
  return (
    <>
      <div className="text-[18px] font-bold leading-tight text-tinta">{brl(l.avista)}{dois && <span className="ml-1 text-[11px] font-normal text-slate-500">à vista</span>}</div>
      {dois && <div className="text-[12px] text-slate-600">{brl(l.parcelado!)} <span className="text-[11px] text-slate-500">parcelado</span></div>}
    </>
  );
}

export default async function Veiculos({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const [u, loja] = await Promise.all([usuarioAtual(), lojaAtual()]);
  // tela do segmento: em empresa que não é loja de veículos, a lista de produtos
  if (loja && loja.segmento !== SEGMENTO_VEICULOS) redirect("/produtos");
  const verResumo = !!u && (await pode(u.papel, "listas.resumo"));
  const { linhas, resumo, marcas } = await listarVeiculos(sp);
  const cards = sp.ver !== "lista";
  const { pagina, porPagina, linhas: visiveis } = paginar(linhas, sp, cards ? POR_PAGINA_CARDS : POR_PAGINA);
  const soma = (ls: LinhaVeiculo[]) => ls.reduce((s, l) => s + l.avista, 0);
  const patio = resumo.estoque.length + resumo.reservado.length;
  const pct = (n: number) => (patio ? (n / patio) * 100 : 0);
  const sit = sp.sit ?? "patio";
  const filtroAberto = sp.busca === "1";

  return (
    <Pagina titulo="Veículos" icone="veiculo" trilha={[{ rotulo: "Veículos", href: "/veiculos" }, { rotulo: "Listar" }]}>
      {verResumo && (
        <Resumo compacto cartoes={[
          { rotulo: "No pátio", valor: String(patio), legenda: <>Valor de venda {brl(soma([...resumo.estoque, ...resumo.reservado]))}</>, icone: "veiculo", cor: "tinta", href: urlCom("/veiculos", sp, { sit: undefined, p: undefined }), ativo: sit === "patio" },
          { rotulo: "Disponíveis", valor: String(resumo.estoque.length), legenda: brl(soma(resumo.estoque)), icone: "confirmado", cor: "verde", pct: pct(resumo.estoque.length), href: urlCom("/veiculos", sp, { sit: "estoque", p: undefined }), ativo: sit === "estoque" },
          { rotulo: "Reservados", valor: String(resumo.reservado.length), legenda: brl(soma(resumo.reservado)), icone: "hoje", cor: "amarelo", pct: pct(resumo.reservado.length), href: urlCom("/veiculos", sp, { sit: "reservado", p: undefined }), ativo: sit === "reservado" },
          { rotulo: "Parados há mais de 90 dias", valor: String(resumo.parados.length), legenda: brl(soma(resumo.parados)), icone: "atrasado", cor: "vermelho", pct: pct(resumo.parados.length), href: urlCom("/veiculos", sp, { sit: "parados", p: undefined }), ativo: sit === "parados" },
          { rotulo: "Vendidos", valor: String(resumo.vendido.length), legenda: brl(soma(resumo.vendido)), icone: "vendas", cor: "cinza", href: urlCom("/veiculos", sp, { sit: "vendido", p: undefined }), ativo: sit === "vendido" },
        ]} />
      )}

      <BarraCadastro base="/veiculos" params={sp} adicionar={{ href: "/veiculos/adicionar", rotulo: "Adicionar veículo" }} placeholder="Placa, chassi, marca ou modelo"
        filtros={<>
          <div className="flex overflow-hidden rounded border border-slate-300">
            <Link href={urlCom("/veiculos", sp, { ver: undefined, p: undefined, pp: undefined })} className={`flex items-center gap-1 px-2.5 py-[6px] text-[13px] ${cards ? "bg-tinta text-white" : "bg-white hover:bg-slate-50"}`} title="Ver em cards"><Icone nome="cards" size={14} /> Cards</Link>
            <Link href={urlCom("/veiculos", sp, { ver: "lista", p: undefined, pp: undefined })} className={`flex items-center gap-1 border-l border-slate-300 px-2.5 py-[6px] text-[13px] ${!cards ? "bg-tinta text-white" : "bg-white hover:bg-slate-50"}`} title="Ver em lista"><Icone nome="lista" size={14} /> Lista</Link>
          </div>
          <Suspenso direita classe="btn-sec whitespace-nowrap" botao={<><Icone nome="filtro" size={14} /> {ORDENS.find((x) => x.valor === (sp.o ?? "recentes"))?.nome ?? "Ordenar"} <Icone nome="abaixo" size={12} /></>}>
            {ORDENS.map((x) => <LinkSuspenso key={x.valor} href={urlCom("/veiculos", sp, { o: x.valor === "recentes" ? undefined : x.valor, p: undefined })}>{x.nome}</LinkSuspenso>)}
          </Suspenso>
        </>} />

      {filtroAberto && (
        <form action="/veiculos" className="cartao no-print mb-3 p-4">
          <input type="hidden" name="busca" value="1" />
          {sp.ver && <input type="hidden" name="ver" value={sp.ver} />}
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label><span className="rotulo">Situação</span>
              <select name="sit" defaultValue={sit} className="campo">
                <option value="patio">No pátio (disponíveis e reservados)</option><option value="estoque">Disponíveis</option><option value="reservado">Reservados</option>
                <option value="parados">Parados há mais de 90 dias</option><option value="vendido">Vendidos</option><option value="sem">Sem estoque</option><option value="todos">Todos</option>
              </select></label>
            <label><span className="rotulo">Condição</span>
              <select name="cond" defaultValue={sp.cond ?? ""} className="campo"><option value="">Todas</option>{CONDICOES.map((c) => <option key={c.valor} value={c.valor}>{c.nome}</option>)}</select></label>
            <label><span className="rotulo">Tipo</span>
              <select name="tipo" defaultValue={sp.tipo ?? ""} className="campo"><option value="">Todos</option>{TIPOS_VEICULO.map((c) => <option key={c.valor} value={c.valor}>{c.nome}</option>)}</select></label>
            <label><span className="rotulo">Marca</span>
              <select name="marca" defaultValue={sp.marca ?? ""} className="campo"><option value="">Todas</option>{marcas.map((m) => <option key={m}>{m}</option>)}</select></label>
            <label><span className="rotulo">Combustível</span>
              <select name="comb" defaultValue={sp.comb ?? ""} className="campo"><option value="">Todos</option>{COMBUSTIVEIS.map((c) => <option key={c.valor} value={c.valor}>{c.nome}</option>)}</select></label>
            <label><span className="rotulo">Câmbio</span>
              <select name="cambio" defaultValue={sp.cambio ?? ""} className="campo"><option value="">Todos</option>{CAMBIOS.map((c) => <option key={c.valor} value={c.valor}>{c.nome}</option>)}</select></label>
            <div className="grid grid-cols-2 gap-2">
              <label><span className="rotulo">Ano de</span><input name="anoDe" defaultValue={sp.anoDe} className="campo" /></label>
              <label><span className="rotulo">até</span><input name="anoAte" defaultValue={sp.anoAte} className="campo" /></label>
            </div>
            <label><span className="rotulo">Preço até (R$)</span><input name="precoAte" defaultValue={sp.precoAte} className="campo" /></label>
            <label><span className="rotulo">Cadastro</span>
              <select name="ativo" defaultValue={sp.ativo ?? "sim"} className="campo"><option value="sim">Somente ativos</option><option value="nao">Somente inativos</option><option value="todos">Todos</option></select></label>
          </div>
          <div className="mt-3 flex gap-2"><button className="btn"><Icone nome="buscar" size={14} /> Buscar</button><Link href="/veiculos?busca=1" className="btn-sec"><Icone nome="fechar" size={14} /> Limpar</Link></div>
        </form>
      )}

      {cards ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {visiveis.map((l) => (
              <div key={l.produtoId} className={`cartao flex flex-col overflow-hidden ${l.ativo ? "" : "opacity-60"}`}>
                <Link href={`/produtos/${l.produtoId}`} className="relative block">
                  <Foto l={l} classe="aspect-[4/3] w-full" />
                  <span className="absolute left-2 top-2"><Selo s={l.situacao} /></span>
                  {l.propostas > 0 && <span className="absolute bottom-2 left-2 rounded bg-violet-700 px-1.5 py-px text-[11px] font-semibold text-white">{l.propostas} proposta{l.propostas > 1 ? "s" : ""}</span>}
                  {l.condicao === "NOVO" && <span className="absolute right-2 top-2 rounded bg-tinta px-1.5 py-px text-[11px] font-semibold text-white">0 km</span>}
                </Link>
                <div className="flex flex-1 flex-col p-3">
                  <Link href={`/produtos/${l.produtoId}`} className="text-[15px] font-semibold leading-tight hover:underline">{titulo(l)}</Link>
                  {l.versao && <div className="truncate text-[12px] text-slate-500" title={l.versao}>{l.versao}</div>}
                  <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[12px] text-slate-600">
                    <span className="flex items-center gap-1"><Icone nome="calendario" size={12} /> {ano(l)}</span>
                    <span className="flex items-center gap-1"><Icone nome="painel" size={12} /> {km(l)}</span>
                    <span className="truncate">{nomeCombustivel(l.combustivel) || "—"}</span>
                    <span className="truncate">{nomeCambio(l.cambio) || "—"}</span>
                    <span className="truncate">{l.cor || "—"}</span>
                    <span className="font-mono">{placaFmt(l.placa) || "—"}</span>
                  </div>
                  <div className="mt-auto flex items-end justify-between pt-3">
                    <div>
                      <Precos l={l} />
                      <div className="text-[11px] text-slate-500">{l.situacao === "vendido" ? `vendido após ${l.dias} dias` : `${l.dias} dias no pátio`}{l.valorFipe ? ` · FIPE ${brl(l.valorFipe)}` : ""}</div>
                    </div>
                    <div className="flex gap-1">
                      {(l.situacao === "estoque" || l.situacao === "reservado") && <Link href={`/veiculos/negociacoes/adicionar?veiculo=${l.produtoId}`} className="btn-icone" title="Nova proposta"><Icone nome="negociacao" size={13} /></Link>}
                      <Link href={`/produtos/${l.produtoId}/editar`} className="btn-icone" title="Editar"><Icone nome="editar" size={13} /></Link>
                      <MenuProduto id={l.produtoId} nome={l.nome} />
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
          {!linhas.length && <div className="cartao py-10 text-center text-slate-500">Nenhum veículo encontrado.</div>}
          <div className="cartao mt-3"><Paginacao base="/veiculos" params={sp} total={linhas.length} pagina={pagina} porPagina={porPagina} opcoes={POR_PAGINA_CARDS} /></div>
        </>
      ) : (
        <div className="cartao overflow-x-auto">
          <table className="tabela">
            <thead><tr>
              <th className="w-20"></th><th>Veículo</th><th className="w-24">Placa</th><th className="w-24">Ano</th><th className="w-28 text-right">Km</th>
              <th className="w-28">Combustível</th><th className="w-24">Cor</th><th className="w-36 text-right">Valor à vista</th><th className="w-24 text-right">Dias</th><th className="w-28">Situação</th><th className="w-24 text-right">Ações</th>
            </tr></thead>
            <tbody>
              {visiveis.map((l) => (
                <tr key={l.produtoId} className={l.ativo ? "" : "text-slate-400"}>
                  <td className="py-1"><Link href={`/produtos/${l.produtoId}`}><Foto l={l} classe="h-12 w-16 rounded" /></Link></td>
                  <td>
                    <Link href={`/produtos/${l.produtoId}`} className="font-semibold hover:underline">{titulo(l)}</Link>
                    {l.condicao === "NOVO" && <span className="ml-1.5 rounded bg-tinta px-1 text-[10px] text-white">0 km</span>}
                    {l.propostas > 0 && <Link href={`/veiculos/negociacoes?veiculo=${l.produtoId}`} className="ml-1.5 rounded bg-violet-700 px-1 text-[10px] text-white">{l.propostas} proposta{l.propostas > 1 ? "s" : ""}</Link>}
                    <div className="text-[11px] text-slate-500">{[l.versao, l.chassi && `Chassi ${l.chassi}`, `Cód. ${l.codigo}`].filter(Boolean).join(" · ")}</div>
                  </td>
                  <td className="font-mono">{placaFmt(l.placa) || "—"}</td>
                  <td>{ano(l)}</td>
                  <td className="text-right">{l.km == null ? "—" : l.km.toLocaleString("pt-BR")}</td>
                  <td>{nomeCombustivel(l.combustivel) || "—"}</td>
                  <td>{l.cor || "—"}</td>
                  <td className="text-right font-semibold">{brl(l.avista)}{l.parcelado != null && l.parcelado !== l.avista && <div className="text-[11px] font-normal text-slate-500">parcelado {brl(l.parcelado)}</div>}</td>
                  <td className="text-right" title={`Entrada em ${dataSP(l.entrada)}`}>{l.dias}</td>
                  <td><Selo s={l.situacao} /></td>
                  <td>
                    <div className="flex justify-end gap-1">
                      {(l.situacao === "estoque" || l.situacao === "reservado") && <Link href={`/veiculos/negociacoes/adicionar?veiculo=${l.produtoId}`} className="btn-icone" title="Nova proposta"><Icone nome="negociacao" size={13} /></Link>}
                      <Link href={`/produtos/${l.produtoId}/editar`} className="btn-icone" title="Editar"><Icone nome="editar" size={13} /></Link>
                      <MenuProduto id={l.produtoId} nome={l.nome} />
                    </div>
                  </td>
                </tr>
              ))}
              {!linhas.length && <tr><td colSpan={11} className="py-10 text-center text-slate-500">Nenhum veículo encontrado.</td></tr>}
            </tbody>
          </table>
          <Paginacao base="/veiculos" params={sp} total={linhas.length} pagina={pagina} porPagina={porPagina} />
        </div>
      )}
    </Pagina>
  );
}
