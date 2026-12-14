"use client";

import { useFormAcao } from "@/components/ui/useFormAcao";
import type { Resultado } from "@/lib/marketplaces/acoes";
import { conectarCanalAcao, desconectarCanalAcao, irParaAutorizacaoCanalAcao, salvarConfigCanalAcao } from "@/lib/marketplaces/motor/acoes";
import type { ConfigCanalTela } from "@/lib/marketplaces/motor/motor";
import { CANAIS, doCanal, noCanal } from "@/lib/marketplaces/motor/canais";
import { Bloco, Campo } from "@/components/ui/Pagina";

type Opcao = { id: string; nome: string };
const Msg = ({ r }: { r: Resultado }) => (r ? <p className={`text-[13px] ${r.ok ? "text-emerald-700" : "text-red-700"}`}>{r.mensagem}</p> : null);

/** Vendas › Marketplaces › (canal): app do marketplace, conexão da loja, regras das vendas, custos e avisos. */
export default function FormCanal({ c, admin, empresas, contas, situacoes, formas, urlCallback }: {
  c: ConfigCanalTela; admin: boolean; empresas: Opcao[]; contas: Opcao[]; situacoes: Opcao[]; formas: Opcao[]; urlCallback: string;
}) {
  const info = CANAIS[c.canal];
  const [r, , salvando, formSalvar] = useFormAcao<Resultado>(salvarConfigCanalAcao, null);
  const [rc, , conectando, formConectar] = useFormAcao<Resultado>(conectarCanalAcao, null);
  const [rd, , desconectando, formDesconectar] = useFormAcao<Resultado>(desconectarCanalAcao, null);
  const cred = info.credenciais;
  return (
    <>
      <form {...formSalvar}>
        <input type="hidden" name="canal" value={c.canal} />
        <Bloco icone="chave" titulo={<>App {doCanal(info).replace(info.nome, "")}<b>{info.nome}</b></>} subtitulo={`Crie o app com a conta da loja (passo a passo em docs). O ${cred.segredo} fica cifrado no servidor e não volta para a tela.`}>
          <fieldset disabled={!admin} className="grid gap-3 md:grid-cols-2">
            <label className="flex items-center gap-2 text-[13px] md:col-span-2"><input type="checkbox" name="ativo" defaultChecked={c.ativo} /> <b>Integração ligada</b></label>
            <Campo rotulo={cred.id} obrigatorio><input name="clientId" defaultValue={c.clientId} className="campo font-mono" placeholder={cred.idAjuda} /></Campo>
            <Campo rotulo={`${cred.segredo}${c.temSegredo ? " (já salvo; em branco mantém)" : ""}`} obrigatorio={!c.temSegredo}>
              <input name="segredo" type="password" autoComplete="new-password" placeholder={c.temSegredo ? "••••••••" : cred.segredo} className="campo" />
            </Campo>
            {cred.extra && <Campo rotulo={cred.extra.rotulo} obrigatorio={cred.extra.obrigatorio}><input name="extra" defaultValue={c.extra} placeholder={cred.extra.ajuda} className="campo font-mono text-[12px]" /></Campo>}
            {info.conexao?.semRedirect ? <input type="hidden" name="redirectUri" value={c.redirectUri} /> : <>
              <Campo rotulo="URL de redirecionamento" obrigatorio><input name="redirectUri" defaultValue={c.redirectUri || urlCallback} className="campo font-mono text-[12px]" /></Campo>
              <p className="-mt-2 text-[11px] text-slate-500 md:col-span-2">
                Cadastre no app o endereço <span className="font-mono">{urlCallback}</span> (volta direto para cá depois de autorizar). Se a página final não for o ERP, cole o endereço dela no passo 2 lá embaixo.
              </p>
            </>}
          </fieldset>
        </Bloco>
        <Bloco icone="vendas" titulo={<>Como os pedidos entram no <b>MXERP</b></>} subtitulo={`Pedido pago vira venda (baixa o estoque e lança a conta a receber, que vence na previsão do repasse). Quando ${info.artigo} ${info.nome} repassa, a conta é baixada e as tarifas são lançadas como despesa paga. NF-e e etiqueta continuam manuais, na central do vendedor.`}>
          <fieldset disabled={!admin} className="grid gap-3 md:grid-cols-3">
            <Campo rotulo="Pedidos a partir de" obrigatorio><input type="date" name="importarDesde" defaultValue={c.importarDesde} required className="campo" /></Campo>
            <Campo rotulo="Situação da venda"><select name="situacaoVendaId" defaultValue={c.situacaoVendaId} className="campo"><option value="">Padrão (lança estoque e financeiro)</option>{situacoes.map((s) => <option key={s.id} value={s.id}>{s.nome}</option>)}</select></Campo>
            <Campo rotulo="Canal de venda"><input name="canalVenda" defaultValue={c.canalVenda} className="campo" /></Campo>
            <Campo rotulo="Conta onde o repasse cai"><select name="contaBancariaId" defaultValue={c.contaBancariaId} className="campo"><option value="">{info.nome} (criada sozinha)</option>{contas.map((s) => <option key={s.id} value={s.id}>{s.nome}</option>)}</select></Campo>
            <Campo rotulo="Forma de pagamento"><select name="formaPagamentoId" defaultValue={c.formaPagamentoId} className="campo"><option value="">{info.nome} (criada sozinha)</option>{formas.map((s) => <option key={s.id} value={s.id}>{s.nome}</option>)}</select></Campo>
            <Campo rotulo="Loja (CNPJ) das vendas"><select name="empresaId" defaultValue={c.empresaId} className="campo"><option value="">{empresas.length ? "Sem loja definida" : "Única"}</option>{empresas.map((s) => <option key={s.id} value={s.id}>{s.nome}</option>)}</select></Campo>
            <Campo rotulo="Dias até o repasse (previsão)"><input name="diasLiberacao" defaultValue={c.diasLiberacao} inputMode="numeric" className="campo" /></Campo>
            <label className="flex items-center gap-2 text-[13px] md:col-span-3"><input type="checkbox" name="cancelarAuto" defaultChecked={c.cancelarAuto} /> Pedido cancelado {noCanal(info)} (antes do repasse) cancela a venda e devolve o estoque</label>
            <label className="flex items-center gap-2 text-[13px] md:col-span-3"><input type="checkbox" name="sincronizarAuto" defaultChecked={c.sincronizarAuto} /> Buscar pedidos e repasses sozinho, de hora em hora (das 8h às 20h)</label>
          </fieldset>
        </Bloco>
        <Bloco icone="percentual" titulo={<>Custos e <b>anúncios</b></>} subtitulo={`Entram na calculadora de preço, na margem de cada anúncio e no lucro de cada pedido. O lucro dos pedidos já repassados usa o valor real que ${info.artigo} ${info.nome} repassou.`}>
          <fieldset disabled={!admin} className="grid gap-3 md:grid-cols-3">
            <Campo rotulo="Imposto sobre a venda (%)"><input name="impostoPct" defaultValue={c.impostoPct} inputMode="decimal" placeholder="vazio = alíquota do Simples" className="campo" /></Campo>
            <Campo rotulo="Embalagem por pedido (R$)"><input name="embalagemCusto" defaultValue={c.embalagemCusto} inputMode="decimal" className="campo" /></Campo>
            <Campo rotulo="Outros custos (% da venda)"><input name="outrosCustosPct" defaultValue={c.outrosCustosPct} inputMode="decimal" placeholder="anúncios pagos, afiliados…" className="campo" /></Campo>
            <Campo rotulo="Margem mínima (%)"><input name="margemMinimaPct" defaultValue={c.margemMinimaPct} inputMode="decimal" className="campo" /></Campo>
            <Campo rotulo="Taxa extra por item (R$)"><input name="tarifaExtraItem" defaultValue={c.tarifaExtraItem} inputMode="decimal" className="campo" /></Campo>
            <label className="flex items-center gap-2 self-end pb-2 text-[13px]"><input type="checkbox" name="sincronizarEstoque" defaultChecked={c.sincronizarEstoque} /> Mandar o estoque do MXERP para os anúncios</label>
            <Campo rotulo={`Tarifa ${doCanal(info)} (uma faixa por linha: a partir de R$; comissão %; taxa fixa R$)`} className="md:col-span-3">
              <textarea name="faixas" defaultValue={c.faixas} rows={4} className="campo font-mono text-[12px]" />
            </Campo>
            <p className="-mt-1 text-[11px] text-slate-500 md:col-span-3">{info.faixasAjuda} Imposto em branco usa a alíquota do Simples da empresa (Fiscal › Impostos).</p>
          </fieldset>
        </Bloco>
        <Bloco icone="whatsapp" titulo={<>Avisos no <b>WhatsApp</b></>} subtitulo="Os avisos saem pelo WhatsApp do MXERP (Configurações › Integrações › WhatsApp) para os números abaixo.">
          <fieldset disabled={!admin} className="grid gap-3 md:grid-cols-3">
            <Campo rotulo="Números que recebem os avisos" className="md:col-span-3"><input name="avisoNumeros" defaultValue={c.avisoNumeros} placeholder="DDD + número, separados por vírgula" className="campo" /></Campo>
            <label className="flex items-center gap-2 text-[13px] md:col-span-3"><input type="checkbox" name="avisoAtendimento" defaultChecked={c.avisoAtendimento} /> Avisar na hora de mensagem de comprador, pedido de cancelamento e de devolução</label>
            <label className="flex items-center gap-2 text-[13px] md:col-span-3"><input type="checkbox" name="avisoDiario" defaultChecked={c.avisoDiario} /> Resumo diário: anúncio que virou prejuízo ou zerou o estoque, e o que está esperando você</label>
          </fieldset>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {admin ? <button className="btn-verde" disabled={salvando}>{salvando ? "Salvando…" : "Salvar"}</button> : <p className="text-[13px] text-slate-500">Só o administrador altera esta configuração.</p>}
            <Msg r={r} />
          </div>
        </Bloco>
      </form>

      <Bloco icone="lojas" titulo={<>Loja {noCanal(info).replace(info.nome, "")}<b>{info.nome}</b></>} subtitulo={c.conectado ? `Conectada: ${c.contaNome ?? c.contaId ?? "loja"}` : "Ainda não conectada"}>
        {!c.clientId ? <p className="text-[13px] text-slate-500">Salve o app acima antes de conectar.</p> : (
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2 text-[13px]">
              <p>1. {info.conexao?.passo1 ?? "Clique no botão, entre com a conta da loja e autorize o app."}</p>
              <form action={irParaAutorizacaoCanalAcao}><input type="hidden" name="canal" value={c.canal} /><button className="btn" disabled={!admin}>{info.conexao?.botao ?? (c.conectado ? "Conectar de novo" : `Conectar com ${info.artigo} ${info.nome}`)}</button></form>
              {c.conectado && <form {...formDesconectar}><input type="hidden" name="canal" value={c.canal} /><button className="btn-sec" disabled={!admin || desconectando}>{desconectando ? "Aguarde…" : "Desconectar"}</button> <Msg r={rd} /></form>}
            </div>
            <form {...formConectar} className="space-y-2">
              <input type="hidden" name="canal" value={c.canal} />
              <p className="text-[13px]">2. {info.conexao?.passo2 ?? <>Se a página final não foi o ERP, cole aqui o endereço completo dela (tem <span className="font-mono">?code=…</span>). Vale por poucos minutos.</>}</p>
              <input name="codigo" required className="campo font-mono text-[12px]" placeholder={info.conexao?.exemplo ?? "https://…/?code=…"} disabled={!admin} />
              <div className="flex items-center gap-3"><button className="btn-sec" disabled={!admin || conectando}>{conectando ? "Conectando…" : "Concluir conexão"}</button><Msg r={rc} /></div>
            </form>
          </div>
        )}
      </Bloco>
    </>
  );
}
