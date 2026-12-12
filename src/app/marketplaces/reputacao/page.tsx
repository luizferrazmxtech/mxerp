import Link from "@/components/Link";
import { exigirArea } from "@/lib/auth/atual";
import { prisma } from "@/lib/db";
import { atualizarExtrasAcao } from "@/lib/marketplaces/acoes";
import type { Reputacao } from "@/lib/marketplaces/extrasML";
import { lojaDoML } from "@/lib/marketplaces/lojaML";
import { CANAL_ML } from "@/lib/marketplaces/tipos";
import { dataHora } from "@/lib/ui/format";
import { Bloco, Pagina } from "@/components/ui/Pagina";
import Resumo, { type Cartao } from "@/components/ui/Resumo";
import BotaoForm from "@/components/marketplaces/BotaoForm";
import OutraEmpresaML from "@/components/marketplaces/OutraEmpresaML";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reputação no Mercado Livre" };

const NIVEIS = [
  { id: "1_red", rotulo: "Vermelho", cor: "#dc2626", texto: "A conta está com a exposição muito reduzida. Resolva reclamações e atrasos antes de qualquer outra coisa." },
  { id: "2_orange", rotulo: "Laranja", cor: "#f97316", texto: "Os anúncios perdem posição na busca. Olhe as reclamações e os atrasos de despacho." },
  { id: "3_yellow", rotulo: "Amarelo", cor: "#eab308", texto: "Ainda vende, mas com menos exposição. Um dos indicadores passou do limite." },
  { id: "4_light_green", rotulo: "Verde claro", cor: "#84cc16", texto: "Boa reputação. Falta pouco para o verde." },
  { id: "5_green", rotulo: "Verde", cor: "#16a34a", texto: "Melhor nível do termômetro: exposição máxima nos anúncios." },
];
const LIDER: Record<string, string> = { silver: "MercadoLíder", gold: "MercadoLíder Gold", platinum: "MercadoLíder Platinum" };
const PERIODO: Record<string, string> = { "60 days": "últimos 60 dias", "365 days": "últimos 365 dias", "60 months": "últimos 60 meses", "3 months": "últimos 3 meses", historic: "desde o início" };
const pct = (v: number | undefined) => (v == null ? "—" : `${(v * 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`);
const periodo = (p: string | undefined) => (p ? PERIODO[p] ?? p : "período do Mercado Livre");

/** Painel de reputação da conta do Mercado Livre: termômetro, MercadoLíder e os três indicadores que derrubam a cor. */
export default async function ReputacaoML() {
  await exigirArea("/marketplaces/reputacao");
  const { r, liberado, empresaML } = await lojaDoML();
  const trilha = [{ rotulo: "Vendas", href: "/vendas" }, { rotulo: "Marketplaces", href: "/marketplaces" }, { rotulo: "Reputação" }];
  if (!liberado) return <Pagina titulo="Reputação no Mercado Livre" icone="estrela" trilha={trilha}><OutraEmpresaML empresa={empresaML} /></Pagina>;

  const rep = (r?.reputacao ?? null) as Reputacao | null;
  const [perguntas, abertas, devolver] = await Promise.all([
    prisma.perguntaMarketplace.count({ where: { canal: CANAL_ML, status: "UNANSWERED" } }),
    prisma.reclamacaoMarketplace.count({ where: { canal: CANAL_ML, status: "opened" } }),
    prisma.reclamacaoMarketplace.count({ where: { canal: CANAL_ML, status: "closed", beneficiado: { contains: "complainant" }, acao: "PENDENTE" } }),
  ]);
  const nivel = NIVEIS.findIndex((n) => n.id === rep?.level_id);
  const m = rep?.metrics ?? {};
  const t = rep?.transactions;
  const indicador = (chave: string, rotulo: string, legenda: string, icone: string): Cartao => {
    const x = m[chave];
    const zero = !x?.value;
    return { rotulo, valor: pct(x?.rate), legenda: `${x?.value ?? 0} ${legenda} · ${periodo(x?.period)}`, icone, cor: zero ? "verde" : "amarelo", pct: Math.min(100, (x?.rate ?? 0) * 100) };
  };
  const vendas = m.sales as { completed?: number; period?: string } | undefined;
  const cartoes: Cartao[] = [
    { rotulo: "Vendas concluídas", valor: String(vendas?.completed ?? "—"), legenda: periodo(vendas?.period), icone: "vendas", cor: "azul" },
    indicador("claims", "Reclamações", "venda(s) com reclamação", "atrasado"),
    indicador("delayed_handling_time", "Despacho com atraso", "envio(s) atrasado(s)", "relogio"),
    indicador("cancellations", "Cancelamentos seus", "venda(s) cancelada(s) por você", "fechar"),
  ];

  return (
    <Pagina titulo="Reputação no Mercado Livre" icone="estrela" trilha={trilha}
      acoes={<div className="flex flex-wrap gap-2">
        <BotaoForm acao={atualizarExtrasAcao} rotulo="Atualizar agora" secundario />
        <Link href="/marketplaces/atendimento" className="btn-sec h-8 text-[12px]">Atendimento</Link>
      </div>}>
      {!rep ? (
        <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">A reputação ainda não foi consultada. Clique em Atualizar agora (ela também é atualizada sozinha uma vez por dia).</p>
      ) : (
        <>
          <Bloco icone="estrela" titulo={<>Termômetro da <b>conta</b></>} subtitulo={`${r?.contaNome ?? "Conta do Mercado Livre"} · atualizado em ${r?.reputacaoEm ? dataHora(r.reputacaoEm) : "—"}`}>
            <div className="flex flex-wrap items-center gap-6">
              <div className="min-w-72 flex-1">
                <div className="flex gap-1" role="img" aria-label={nivel >= 0 ? `Nível ${NIVEIS[nivel].rotulo}` : "Sem nível"}>
                  {NIVEIS.map((n, i) => <span key={n.id} className="h-3 flex-1 rounded-sm" style={{ background: n.cor, opacity: i === nivel ? 1 : 0.22 }} />)}
                </div>
                <div className="mt-2 text-[15px] font-semibold" style={nivel >= 0 ? { color: NIVEIS[nivel].cor } : undefined}>{nivel >= 0 ? NIVEIS[nivel].rotulo : "Ainda sem cor"}</div>
                <p className="max-w-xl text-[13px] text-slate-600">{nivel >= 0 ? NIVEIS[nivel].texto : "O Mercado Livre só dá uma cor depois das primeiras vendas concluídas."}</p>
              </div>
              <div className="text-[13px]">
                <div className="text-slate-500">Medalha</div>
                <div className="text-[15px] font-semibold">{rep.power_seller_status ? LIDER[rep.power_seller_status] ?? rep.power_seller_status : "Sem medalha MercadoLíder"}</div>
                {t && <div className="mt-2 text-slate-600">{t.completed ?? 0} venda(s) concluída(s) e {t.canceled ?? 0} cancelada(s) {periodo(t.period)}</div>}
                {t?.ratings && <div className="text-slate-600">Avaliações: {pct(t.ratings.positive)} positivas · {pct(t.ratings.neutral)} neutras · {pct(t.ratings.negative)} negativas</div>}
              </div>
            </div>
          </Bloco>
          <Resumo cartoes={cartoes} />
          <p className="mb-4 max-w-4xl text-[12px] text-slate-500">Os três indicadores acima são os que mudam a cor. O limite de cada cor é definido pelo Mercado Livre e aparece no painel de reputação da sua conta de vendedor (ele muda com o volume de vendas), por isso o MXERP mostra os números sem inventar um limite.</p>
        </>
      )}
      <Bloco icone="alerta" titulo={<>O que está <b>esperando você</b></>} subtitulo="Pergunta sem resposta e reclamação parada são o que mais pesa na reputação.">
        <div className="grid gap-3 text-[13px] sm:grid-cols-3">
          <Link href="/marketplaces/atendimento" className="rounded border px-3 py-2 hover:bg-slate-50"><b className={`block text-[20px] ${perguntas ? "text-amber-700" : "text-emerald-700"}`}>{perguntas}</b>pergunta(s) sem resposta</Link>
          <Link href="/marketplaces/atendimento?aba=reclamacoes" className="rounded border px-3 py-2 hover:bg-slate-50"><b className={`block text-[20px] ${abertas ? "text-red-700" : "text-emerald-700"}`}>{abertas}</b>reclamação(ões) em aberto</Link>
          <Link href="/marketplaces/atendimento?aba=reclamacoes" className="rounded border px-3 py-2 hover:bg-slate-50"><b className={`block text-[20px] ${devolver ? "text-amber-700" : "text-emerald-700"}`}>{devolver}</b>devolução(ões) para confirmar no MXERP</Link>
        </div>
      </Bloco>
    </Pagina>
  );
}
