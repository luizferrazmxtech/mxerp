"use client";

import { useFormAcao } from "@/components/ui/useFormAcao";
import type { Resultado } from "@/lib/marketplaces/acoes";
import { conectarShopeeAcao, desconectarShopeeAcao, irParaAutorizacaoShopeeAcao, salvarConfigShopeeAcao } from "@/lib/marketplaces/acoesShopee";
import type { ConfigShopeeTela } from "@/lib/marketplaces/shopee";
import { HOSTS_SHOPEE } from "@/lib/marketplaces/tiposShopee";
import { Bloco, Campo } from "@/components/ui/Pagina";

type Opcao = { id: string; nome: string };
const Msg = ({ r }: { r: Resultado }) => (r ? <p className={`text-[13px] ${r.ok ? "text-emerald-700" : "text-red-700"}`}>{r.mensagem}</p> : null);

/** Vendas › Marketplaces › Shopee: app da Open Platform, conexão da loja, regras das vendas, custos e avisos. */
export default function FormShopee({ c, admin, empresas, contas, situacoes, formas, urlCallback }: {
  c: ConfigShopeeTela; admin: boolean; empresas: Opcao[]; contas: Opcao[]; situacoes: Opcao[]; formas: Opcao[]; urlCallback: string;
}) {
  const [r, , salvando, formSalvar] = useFormAcao<Resultado>(salvarConfigShopeeAcao, null);
  const [rc, , conectando, formConectar] = useFormAcao<Resultado>(conectarShopeeAcao, null);
  const [rd, , desconectando, formDesconectar] = useFormAcao<Resultado>(async () => desconectarShopeeAcao(), null);
  return (
    <>
      <form {...formSalvar}>
        <Bloco icone="chave" titulo={<>App da <b>Shopee Open Platform</b></>} subtitulo="Crie o app em open.shopee.com com a conta da loja (tipo ERP System). A Partner Key fica cifrada no servidor e não volta para a tela.">
          <fieldset disabled={!admin} className="grid gap-3 md:grid-cols-2">
            <label className="flex items-center gap-2 text-[13px] md:col-span-2"><input type="checkbox" name="ativo" defaultChecked={c.ativo} /> <b>Integração ligada</b></label>
            <Campo rotulo="Partner ID (Live)" obrigatorio><input name="partnerId" defaultValue={c.partnerId} inputMode="numeric" className="campo font-mono" /></Campo>
            <Campo rotulo={`Partner Key${c.temKey ? " (já salva; em branco mantém)" : ""}`} obrigatorio={!c.temKey}>
              <input name="partnerKey" type="password" autoComplete="new-password" placeholder={c.temKey ? "••••••••" : "Chave do app (Live Partner Key)"} className="campo" />
            </Campo>
            <Campo rotulo="URL de redirecionamento" obrigatorio><input name="redirectUri" defaultValue={c.redirectUri || urlCallback} className="campo font-mono text-[12px]" /></Campo>
            <Campo rotulo="Endereço da API"><select name="apiHost" defaultValue={c.apiHost} className="campo">{HOSTS_SHOPEE.map((h) => <option key={h.host} value={h.host}>{h.rotulo} · {h.host.replace("https://", "")}</option>)}</select></Campo>
            <p className="-mt-2 text-[11px] text-slate-500 md:col-span-2">
              Com o ERP no endereço público use <span className="font-mono">{urlCallback}</span> (volta direto para cá) e cadastre o domínio dele no app da Shopee. Se a página final não for o ERP, cole o endereço dela no passo 2 lá embaixo.
            </p>
          </fieldset>
        </Bloco>
        <Bloco icone="vendas" titulo={<>Como os pedidos entram no <b>MXERP</b></>} subtitulo="Pedido pago vira venda (baixa o estoque e lança a conta a receber, que vence na previsão do repasse). Quando a Shopee libera o repasse, a conta é baixada e as tarifas são lançadas como despesa paga. NF-e e etiqueta continuam manuais, na Central do Vendedor.">
          <fieldset disabled={!admin} className="grid gap-3 md:grid-cols-3">
            <Campo rotulo="Pedidos a partir de" obrigatorio><input type="date" name="importarDesde" defaultValue={c.importarDesde} required className="campo" /></Campo>
            <Campo rotulo="Situação da venda"><select name="situacaoVendaId" defaultValue={c.situacaoVendaId} className="campo"><option value="">Padrão (lança estoque e financeiro)</option>{situacoes.map((s) => <option key={s.id} value={s.id}>{s.nome}</option>)}</select></Campo>
            <Campo rotulo="Canal de venda"><input name="canalVenda" defaultValue={c.canalVenda} className="campo" /></Campo>
            <Campo rotulo="Conta onde o repasse cai"><select name="contaBancariaId" defaultValue={c.contaBancariaId} className="campo"><option value="">Shopee (criada sozinha)</option>{contas.map((s) => <option key={s.id} value={s.id}>{s.nome}</option>)}</select></Campo>
            <Campo rotulo="Forma de pagamento"><select name="formaPagamentoId" defaultValue={c.formaPagamentoId} className="campo"><option value="">Shopee (criada sozinha)</option>{formas.map((s) => <option key={s.id} value={s.id}>{s.nome}</option>)}</select></Campo>
            <Campo rotulo="Loja (CNPJ) das vendas"><select name="empresaId" defaultValue={c.empresaId} className="campo"><option value="">{empresas.length ? "Sem loja definida" : "Única"}</option>{empresas.map((s) => <option key={s.id} value={s.id}>{s.nome}</option>)}</select></Campo>
            <Campo rotulo="Dias até o repasse (previsão)"><input name="diasLiberacao" defaultValue={c.diasLiberacao} inputMode="numeric" className="campo" /></Campo>
            <label className="flex items-center gap-2 text-[13px] md:col-span-3"><input type="checkbox" name="cancelarAuto" defaultChecked={c.cancelarAuto} /> Pedido cancelado na Shopee (antes do repasse) cancela a venda e devolve o estoque</label>
            <label className="flex items-center gap-2 text-[13px] md:col-span-3"><input type="checkbox" name="sincronizarAuto" defaultChecked={c.sincronizarAuto} /> Buscar pedidos e repasses sozinho, de hora em hora (das 8h às 20h)</label>
          </fieldset>
        </Bloco>
        <Bloco icone="percentual" titulo={<>Custos e <b>anúncios</b></>} subtitulo="Entram na calculadora de preço, na margem de cada anúncio e no lucro de cada pedido. O lucro dos pedidos já repassados usa o valor real que a Shopee repassou.">
          <fieldset disabled={!admin} className="grid gap-3 md:grid-cols-3">
            <Campo rotulo="Imposto sobre a venda (%)"><input name="impostoPct" defaultValue={c.impostoPct} inputMode="decimal" placeholder="vazio = alíquota do Simples" className="campo" /></Campo>
            <Campo rotulo="Embalagem por pedido (R$)"><input name="embalagemCusto" defaultValue={c.embalagemCusto} inputMode="decimal" className="campo" /></Campo>
            <Campo rotulo="Outros custos (% da venda)"><input name="outrosCustosPct" defaultValue={c.outrosCustosPct} inputMode="decimal" placeholder="Shopee Ads, campanhas de destaque…" className="campo" /></Campo>
            <Campo rotulo="Margem mínima (%)"><input name="margemMinimaPct" defaultValue={c.margemMinimaPct} inputMode="decimal" className="campo" /></Campo>
            <Campo rotulo="Taxa extra por item (R$)"><input name="tarifaExtraItem" defaultValue={c.tarifaExtraItem} inputMode="decimal" placeholder="ex.: 3 (CPF com mais de 450 pedidos)" className="campo" /></Campo>
            <label className="flex items-center gap-2 self-end pb-2 text-[13px]"><input type="checkbox" name="sincronizarEstoque" defaultChecked={c.sincronizarEstoque} /> Mandar o estoque do MXERP para os anúncios</label>
            <Campo rotulo="Tabela de comissão da Shopee (uma faixa por linha: a partir de R$; comissão %; taxa fixa R$)" className="md:col-span-3">
              <textarea name="faixas" defaultValue={c.faixas} rows={5} className="campo font-mono text-[12px]" />
            </Campo>
            <p className="-mt-1 text-[11px] text-slate-500 md:col-span-3">Já vem com a tabela de 2026 para CNPJ (o frete grátis está dentro da comissão). Se a Shopee mudar as taxas, ajuste aqui. Imposto em branco usa a alíquota do Simples da empresa da Shopee (Fiscal › Impostos).</p>
          </fieldset>
        </Bloco>
        <Bloco icone="whatsapp" titulo={<>Avisos no <b>WhatsApp</b></>} subtitulo="Os avisos saem pelo WhatsApp do MXERP (Configurações › Integrações › WhatsApp) para os números abaixo.">
          <fieldset disabled={!admin} className="grid gap-3 md:grid-cols-3">
            <Campo rotulo="Números que recebem os avisos" className="md:col-span-3"><input name="avisoNumeros" defaultValue={c.avisoNumeros} placeholder="DDD + número, separados por vírgula" className="campo" /></Campo>
            <label className="flex items-center gap-2 text-[13px] md:col-span-3"><input type="checkbox" name="avisoAtendimento" defaultChecked={c.avisoAtendimento} /> Avisar na hora de avaliação nova, mensagem de comprador e pedido de devolução</label>
            <label className="flex items-center gap-2 text-[13px] md:col-span-3"><input type="checkbox" name="avisoDiario" defaultChecked={c.avisoDiario} /> Resumo diário: anúncio que virou prejuízo ou zerou o estoque, e o que está esperando você</label>
          </fieldset>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {admin ? <button className="btn-verde" disabled={salvando}>{salvando ? "Salvando…" : "Salvar"}</button> : <p className="text-[13px] text-slate-500">Só o administrador altera esta configuração.</p>}
            <Msg r={r} />
          </div>
        </Bloco>
      </form>

      <Bloco icone="lojas" titulo={<>Loja na <b>Shopee</b></>} subtitulo={c.conectado ? `Conectada: ${c.shopNome ?? c.shopId ?? "loja da Shopee"}` : "Ainda não conectada"}>
        {!c.partnerId ? <p className="text-[13px] text-slate-500">Salve o app acima antes de conectar.</p> : (
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2 text-[13px]">
              <p>1. Clique no botão, entre com a conta da loja e autorize o app (escolha a loja, não a conta principal).</p>
              <form action={irParaAutorizacaoShopeeAcao}><button className="btn" disabled={!admin}>{c.conectado ? "Conectar de novo" : "Conectar com a Shopee"}</button></form>
              {c.conectado && <form {...formDesconectar}><button className="btn-sec" disabled={!admin || desconectando}>{desconectando ? "Aguarde…" : "Desconectar"}</button> <Msg r={rd} /></form>}
            </div>
            <form {...formConectar} className="space-y-2">
              <p className="text-[13px]">2. Se a página final não foi o ERP, cole aqui o endereço completo dela (tem <span className="font-mono">?code=…&amp;shop_id=…</span>). Vale por 10 minutos.</p>
              <input name="codigo" required className="campo font-mono text-[12px]" placeholder="https://…/?code=…&shop_id=…" disabled={!admin} />
              <div className="flex items-center gap-3"><button className="btn-sec" disabled={!admin || conectando}>{conectando ? "Conectando…" : "Concluir conexão"}</button><Msg r={rc} /></div>
            </form>
          </div>
        )}
      </Bloco>
    </>
  );
}
