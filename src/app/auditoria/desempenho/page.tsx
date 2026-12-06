import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { exigirUsuario } from "@/lib/auth/atual";
import { estadoDeTodos, resumir, zerarEmTodos, LENTO_MS, TRAVADA_MS } from "@/lib/desempenho/medidor";
import { dataHora } from "@/lib/ui/format";
import { Pagina } from "@/components/ui/Pagina";

export const dynamic = "force-dynamic";
export const metadata = { title: "Desempenho do sistema" };

async function recomecar() {
  "use server";
  await exigirUsuario(["ADMIN"]);
  zerarEmTodos();
  revalidatePath("/auditoria/desempenho");
}

const tempo = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} s` : `${ms} ms`);
// verde até 0,2 s (parece instantâneo), amarelo até 1 s, vermelho acima
const cor = (ms: number) => (ms > 1000 ? "text-red-700 font-semibold" : ms > 200 ? "text-amber-700" : "text-emerald-700");
const duracao = (min: number) => (min >= 2880 ? `${Math.round(min / 1440)} dias` : min >= 120 ? `${Math.round(min / 60)} horas` : `${min} min`);

// só o administrador chega aqui: o layout de /auditoria confere a área (além do middleware)
export default async function Desempenho() {
  const empresas = await prisma.empresa.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, nomeFantasia: true, razaoSocial: true } });
  const nomes = new Map(empresas.map((e) => [e.id, e.nomeFantasia || e.razaoSocial]));
  if (empresas[0]) nomes.set("", nomes.get(empresas[0].id)!);
  const r = resumir(await estadoDeTodos(), nomes, 200);
  const telas = r.linhas.filter((l) => l.tipo !== "busca antecipada").slice(0, 60);
  const antecipadas = r.linhas.filter((l) => l.tipo === "busca antecipada").reduce((s, l) => s + l.n, 0);
  return (
    <Pagina titulo="Desempenho do sistema" icone="grafico" trilha={[{ rotulo: "Configurações" }, { rotulo: "Desempenho do sistema" }]}
      acoes={<form action={recomecar}><button className="btn-sec" title="Zera a contagem para medir só o que acontecer a partir de agora">Recomeçar a contagem</button></form>}>
      <div className="mb-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="cartao p-3"><div className="text-[12px] text-slate-500">Medindo desde</div><div className="text-[18px]">{dataHora(r.desde)}</div><div className="text-[11px] text-slate-500">há {duracao(r.minutos)} (recomeça quando o sistema reinicia)</div></div>
        <div className="cartao p-3"><div className="text-[12px] text-slate-500">Pedidos atendidos</div><div className="text-[18px]">{r.pedidos.toLocaleString("pt-BR")}</div><div className="text-[11px] text-slate-500">{antecipadas ? `${antecipadas.toLocaleString("pt-BR")} foram buscas antecipadas do navegador` : "cada tela aberta, clique ou gravação"}</div></div>
        <div className="cartao p-3"><div className="text-[12px] text-slate-500">Pedidos que passaram de {LENTO_MS / 1000} segundo</div><div className={`text-[18px] ${r.lentos.length ? "text-amber-700" : "text-emerald-700"}`}>{r.lentos.length >= 40 ? "40 ou mais" : r.lentos.length}</div><div className="text-[11px] text-slate-500">os últimos aparecem abaixo</div></div>
        <div className="cartao p-3"><div className="text-[12px] text-slate-500">Maior parada do servidor</div><div className={`text-[18px] ${cor(r.maiorTravadaMs)}`}>{tempo(r.maiorTravadaMs)}</div><div className="text-[11px] text-slate-500">nesse intervalo ninguém foi atendido</div></div>
      </div>

      <div className="cartao mb-3 overflow-x-auto">
        <div className="border-b px-3 py-2 text-[13px] text-slate-700">
          <b>Telas que mais pesaram</b>, da que somou mais tempo para a que somou menos. É o tempo que o servidor levou para responder
          (não inclui a internet de quem está usando). <b>Metade</b> e <b>95%</b>: tempo dentro do qual ficaram metade e 95% das vezes.
        </div>
        <table className="tabela">
          <thead><tr><th>Tela</th><th className="w-48">Empresa</th><th className="w-28">Tipo</th><th className="w-20 text-right">Vezes</th><th className="w-24 text-right">Metade</th><th className="w-24 text-right">95%</th><th className="w-24 text-right">Pior</th><th className="w-24 text-right">Soma</th></tr></thead>
          <tbody>
            {telas.map((l) => (
              <tr key={`${l.tipo}|${l.empresa}|${l.rota}`}>
                <td className="font-mono text-[12px]">{l.rota}{l.erros > 0 && <span className="ml-2 text-red-700">({l.erros} com erro)</span>}</td>
                <td>{l.empresa}</td>
                <td className="text-[12px] text-slate-600">{l.tipo}</td>
                <td className="text-right">{l.n.toLocaleString("pt-BR")}</td>
                <td className={`text-right ${cor(l.p50)}`}>{tempo(l.p50)}</td>
                <td className={`text-right ${cor(l.p95)}`}>{tempo(l.p95)}</td>
                <td className={`text-right ${cor(l.maxMs)}`}>{tempo(l.maxMs)}</td>
                <td className="text-right text-slate-600">{l.totalS.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s</td>
              </tr>
            ))}
            {!telas.length && <tr><td colSpan={8} className="py-8 text-center text-slate-500">Nenhum pedido medido ainda.</td></tr>}
          </tbody>
        </table>
        <div className="border-t px-3 py-2 text-[11px] text-slate-500">
          Tipo: <b>tela</b> = aberta direto (endereço ou F5); <b>navegação</b> = clique num link ou no menu; <b>ação</b> = salvar, baixar, excluir; <b>api</b> = busca de campo, exportação, integração.
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="cartao overflow-x-auto">
          <div className="border-b px-3 py-2 text-[13px]"><b>Últimos pedidos acima de {LENTO_MS / 1000} segundo</b></div>
          <table className="tabela">
            <thead><tr><th className="w-36">Quando</th><th>Tela</th><th className="w-40">Empresa</th><th className="w-24">Tipo</th><th className="w-20 text-right">Tempo</th></tr></thead>
            <tbody>
              {r.lentos.map((p, i) => (
                <tr key={i}><td className="text-[12px]">{dataHora(new Date(p.quando))}</td><td className="font-mono text-[12px]">{p.rota}{p.status >= 500 && <span className="ml-2 text-red-700">erro {p.status}</span>}</td><td>{p.empresa}</td><td className="text-[12px] text-slate-600">{p.tipo}</td><td className={`text-right ${cor(p.ms)}`}>{tempo(p.ms)}</td></tr>
              ))}
              {!r.lentos.length && <tr><td colSpan={5} className="py-6 text-center text-slate-500">Nenhum. Tudo respondeu em menos de {LENTO_MS / 1000} segundo.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="cartao overflow-x-auto">
          <div className="border-b px-3 py-2 text-[13px]"><b>Últimas paradas do servidor acima de {TRAVADA_MS} ms</b> ({r.travadas.some((t) => t.processo) ? "uma tarefa pesada segurou os pedidos daquele processo; os outros seguiram atendendo" : "uma tarefa pesada segurou todo mundo"})</div>
          <table className="tabela">
            <thead><tr><th>Quando</th><th className="w-28 text-right">Duração</th></tr></thead>
            <tbody>
              {r.travadas.map((t, i) => <tr key={i}><td className="text-[12px]">{dataHora(new Date(t.quando))}{t.processo ? <span className="text-slate-500"> · processo {t.processo}</span> : null}</td><td className={`text-right ${cor(t.ms)}`}>{tempo(t.ms)}</td></tr>)}
              {!r.travadas.length && <tr><td colSpan={2} className="py-6 text-center text-slate-500">Nenhuma.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </Pagina>
  );
}
