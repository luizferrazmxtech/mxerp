import Link from "@/components/Link";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import { exigirArea } from "@/lib/auth/atual";
import { prisma } from "@/lib/db";
import { nomeLoja } from "@/lib/empresa/atual";
import { configTela } from "@/lib/marketplaces/motor/motor";
import { sincronizarCanalAcao } from "@/lib/marketplaces/motor/acoes";
import { canalPorSlug, doCanal } from "@/lib/marketplaces/motor/canais";
import { dataHora } from "@/lib/ui/format";
import { Bloco, Pagina } from "@/components/ui/Pagina";
import FormCanal from "@/components/marketplaces/FormCanal";
import BotaoForm from "@/components/marketplaces/BotaoForm";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ canal: string }> }) {
  return { title: canalPorSlug((await params).canal)?.nome ?? "Marketplace" };
}

/** Vendas › Marketplaces › TikTok Shop (e os próximos do motor): configuração, conexão e o que a API deixa de fora. */
export default async function ConfigCanal({ params, searchParams }: { params: Promise<{ canal: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const info = canalPorSlug((await params).canal);
  if (!info) notFound();
  const u = await exigirArea(`/marketplaces/${info.slug}`);
  const sp = await searchParams;
  const h = await headers();
  const origem = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host") ?? "seu-erp"}`;
  const [c, empresas, contas, situacoes, formas] = await Promise.all([
    configTela(info.canal),
    prisma.empresa.findMany({ where: { ativa: true }, orderBy: { createdAt: "asc" }, select: { id: true, razaoSocial: true, nomeFantasia: true } }),
    prisma.contaBancaria.findMany({ where: { ativa: true }, orderBy: { nome: "asc" }, select: { id: true, nome: true } }),
    prisma.situacaoVendaConfig.findMany({ where: { financeiro: true }, orderBy: { ordem: "asc" }, select: { id: true, nome: true } }),
    prisma.formaPagamento.findMany({ where: { ativa: true }, orderBy: { nome: "asc" }, select: { id: true, nome: true } }),
  ]);
  const urlAviso = c.webhookToken ? `${origem}/api/marketplaces/${info.slug}/notificacoes/${c.webhookToken}` : null;
  return (
    <Pagina titulo={info.nome} icone={info.icone} trilha={[{ rotulo: "Vendas", href: "/vendas" }, { rotulo: "Marketplaces", href: "/marketplaces" }, { rotulo: info.nome }]}
>
      {sp.ok && <p className="mb-3 rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-[13px] text-emerald-800">{sp.ok}</p>}
      {sp.erro && <p className="mb-3 rounded border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-800">{sp.erro}</p>}
      {c.conectado && (
        <div className="cartao mb-3 flex flex-wrap items-center gap-3 p-3 text-[13px]">
          <span>Última busca: <b>{c.ultimaSincEm ? dataHora(c.ultimaSincEm) : "nunca"}</b>{c.ultimaSincMsg ? ` · ${c.ultimaSincMsg}` : ""}</span>
          <span className="ml-auto"><BotaoForm acao={sincronizarCanalAcao} campos={{ canal: info.canal }} rotulo="Sincronizar agora" /></span>
        </div>
      )}
      <FormCanal c={c} admin={u.papel === "ADMIN"} urlCallback={`${origem}/api/marketplaces/${info.slug}/callback`}
        empresas={empresas.map((e) => ({ id: e.id, nome: nomeLoja(e) }))} contas={contas} situacoes={situacoes} formas={formas} />
      <div className="mb-3 rounded border border-sky-200 bg-sky-50 px-3 py-2 text-[13px] text-sky-900">
        {info.webhookAutomatico ? <>
          <b>Avisos na hora:</b> ao conectar, o MXERP se inscreve sozinho nos avisos {doCanal(info)} (o endereço do ERP precisa ser https). Assim o pedido entra na hora;
          os repasses continuam na busca de hora em hora.
        </> : info.recursos.webhook ? <>
          <b>Avisos na hora (opcional):</b> no app, em Webhooks, cadastre o endereço
          {urlAviso ? <> <span className="break-all font-mono text-[12px]">{urlAviso}</span></> : " que aparece aqui depois de salvar"} e ligue as mudanças de pedido, devolução e mensagem.
          Assim o pedido entra na hora; sem isso, entra na busca de hora em hora.
        </> : <>Os pedidos e repasses entram na busca de hora em hora (ou no botão Sincronizar agora).</>} Produtos são ligados pelo SKU do anúncio (igual ao código do produto); o que não casar aparece em{" "}
        <Link href={`/marketplaces/${info.slug}/anuncios?f=sem`} className="underline">Anúncios › Sem produto</Link>.
      </div>
      <Bloco icone="alerta" titulo={<>O que a API {doCanal(info).replace(info.nome, "")}<b>{info.nome}</b> não deixa fazer</>}>
        <ul className="ml-5 list-disc space-y-1 text-[13px] text-slate-700">{info.limitacoes.map((l) => <li key={l}>{l}</li>)}<li>NF-e e etiqueta continuam manuais (sua regra): emita no MXERP e informe na central do vendedor.</li></ul>
      </Bloco>
    </Pagina>
  );
}
