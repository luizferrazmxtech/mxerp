"use client";

import Icone from "@/components/Icone";
import Suspenso from "@/components/ui/Suspenso";
import LinkSuspenso from "@/components/ui/LinkSuspenso";
import BotaoAcao from "@/components/ui/BotaoAcao";
import BotaoExcluir from "@/components/ui/BotaoExcluir";
import { clonarVendaAcao, emitirNotaVendaAcao, excluirVendaAcao } from "@/lib/vendas/acoes";

const ITEM = "flex items-center gap-2 px-3 py-[7px] hover:bg-slate-100";

/** O que o menu ⋮ precisa saber de cada venda. Nomes curtos de propósito: isto vai em todas as linhas da lista. */
export type DadosMenuVenda = {
  id: string;
  /** número da venda (para as perguntas de confirmação) */
  n: number;
  /** token do link de cobrança */
  tk: string;
  /** endereço de "Alterar situação" (a própria lista, com a venda escolhida) */
  sit: string;
  /** venda concluída com produtos / com serviços e ainda sem a nota: pode emitir */
  nfe?: boolean;
  nfse?: boolean;
  /** quem está vendo pode cancelar e a venda ainda pode ser cancelada */
  canc?: boolean;
};

/**
 * Menu ⋮ de cada venda da lista, montado no navegador a partir de poucos dados (como o das OS, MenuOs). Montado no
 * servidor, o menu inteiro ia em todas as linhas mesmo fechado. As ações conferem a permissão de quem chama.
 */
export default function MenuVenda({ v, balcao, financeiro }: { v: DadosMenuVenda; balcao?: boolean; financeiro?: boolean }) {
  return (
    <Suspenso direita classe="btn-icone" botao={<Icone nome="opcoes" size={13} />}>
      <a href={`/cobranca/${v.tk}`} target="_blank" className={ITEM}><Icone nome="dinheiro" size={15} /> Link de cobrança</a>
      <LinkSuspenso href={v.sit} icone="atualizar">Alterar situação</LinkSuspenso>
      <a href={`/vendas/${v.id}/imprimir`} target="_blank" className={ITEM}><Icone nome="imprimir" size={15} /> Imprimir</a>
      {balcao && <a href={`/pdv/cupom/${v.id}/imprimir`} target="_blank" className={ITEM}><Icone nome="imprimir" size={15} /> Cupom de conferência</a>}
      <LinkSuspenso href={`/vendas/${v.id}?compartilhar=1`} icone="compartilhar">Compartilhar</LinkSuspenso>
      {v.nfe && <BotaoAcao acao={() => emitirNotaVendaAcao(v.id, "NFE")} icone="notas" confirmar={`Emitir a NF-e da venda nº ${v.n}?`}>Emitir NF-e</BotaoAcao>}
      {v.nfse && <BotaoAcao acao={() => emitirNotaVendaAcao(v.id, "NFSE")} icone="notas" confirmar={`Emitir a NFS-e da venda nº ${v.n}?`}>Emitir NFS-e</BotaoAcao>}
      {!balcao && <BotaoAcao acao={() => clonarVendaAcao(v.id)} icone="copiar">Gerar cópia</BotaoAcao>}
      {financeiro && <LinkSuspenso href={`/financeiro?tipo=RECEBER&periodo=todos&doc=${v.id}`} icone="financeiro">Ver no financeiro</LinkSuspenso>}
      {v.canc && <LinkSuspenso href={`/vendas/${v.id}?cancelar=1`} icone="fechar">Cancelar venda</LinkSuspenso>}
      <BotaoExcluir acao={() => excluirVendaAcao(v.id)} pergunta={`Excluir a venda nº ${v.n}? O estoque volta e as contas a receber em aberto são apagadas.`} rotulo="Excluir" />
    </Suspenso>
  );
}
