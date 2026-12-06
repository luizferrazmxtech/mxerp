"use client";

import Icone from "@/components/Icone";
import Suspenso from "@/components/ui/Suspenso";
import LinkSuspenso from "@/components/ui/LinkSuspenso";
import BotaoAcao from "@/components/ui/BotaoAcao";
import BotaoExcluir from "@/components/ui/BotaoExcluir";
import { estornarContaAcao, excluirContaAcao } from "@/app/financeiro/actions";

/** O que o menu ⋮ precisa saber de cada conta. Nomes curtos de propósito: isto vai em todas as linhas da lista. */
export type DadosMenuConta = {
  id: string;
  /** descrição da conta (para as perguntas de confirmação) */
  d: string;
  /** já baixada */
  pg?: boolean;
  /** baixada que pode ser estornada (não é transferência entre contas) */
  est?: boolean;
  /** PDF do boleto, se há um que dá para abrir */
  pdf?: string;
  /** documento de origem: [endereço, ícone, texto] */
  orig?: [string, string, string];
  /** conta avulsa em aberto: pode excluir; vem o valor já escrito para a pergunta */
  exc?: string;
};

/** Menu ⋮ de cada conta a pagar/receber da lista, montado no navegador a partir de poucos dados (como MenuOs). */
export default function MenuConta({ l, pagar }: { l: DadosMenuConta; pagar: boolean }) {
  return (
    <Suspenso direita classe="btn-icone" botao={<Icone nome="opcoes" size={13} />}>
      {!l.pg && <LinkSuspenso href={`/financeiro/lancamentos/${l.id}#baixa`} icone="confirmado">{pagar ? "Confirmar pagamento" : "Confirmar recebimento"}</LinkSuspenso>}
      {l.est && <BotaoAcao acao={() => estornarContaAcao(l.id)} icone="atualizar" confirmar={`Estornar a baixa de "${l.d}"? A conta volta a ficar em aberto.`}>Estornar baixa</BotaoAcao>}
      {!pagar && l.pdf && <a href={l.pdf} target="_blank" rel="noreferrer" className="flex items-center gap-2 px-3 py-[7px] hover:bg-slate-100"><Icone nome="boleto" size={15} /> Abrir boleto</a>}
      {!pagar && !l.pg && <LinkSuspenso href={`/financeiro/lancamentos/${l.id}#boleto`} icone="envios">{l.pdf ? "Enviar ou cancelar boleto" : "Emitir boleto"}</LinkSuspenso>}
      {l.orig && <LinkSuspenso href={l.orig[0]} icone={l.orig[1]}>{l.orig[2]}</LinkSuspenso>}
      <LinkSuspenso href={`/financeiro/adicionar?tipo=${pagar ? "PAGAR" : "RECEBER"}&copia=${l.id}`} icone="copiar">Duplicar</LinkSuspenso>
      {l.exc && <BotaoExcluir acao={() => excluirContaAcao(l.id)} pergunta={`Excluir "${l.d}" (${l.exc})?`} rotulo="Excluir" />}
    </Suspenso>
  );
}
