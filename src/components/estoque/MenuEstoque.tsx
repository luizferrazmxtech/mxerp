"use client";

import Icone from "@/components/Icone";
import Suspenso from "@/components/ui/Suspenso";
import LinkSuspenso from "@/components/ui/LinkSuspenso";

/** Menu ⋮ de cada produto da consulta de estoque, montado no navegador só com o id (como MenuOs). */
export default function MenuEstoque({ id }: { id: string }) {
  return (
    <Suspenso direita classe="btn-icone" botao={<Icone nome="opcoes" size={13} />}>
      <LinkSuspenso href={`/produtos/${id}?aba=movimentacoes`} icone="atualizar">Movimentações (kardex)</LinkSuspenso>
      <LinkSuspenso href={`/estoque/produto/${id}#entrada`} icone="mais">Dar entrada / saída</LinkSuspenso>
      <LinkSuspenso href={`/estoque/produto/${id}#transferir`} icone="transferir">Mudar de prateleira</LinkSuspenso>
      <LinkSuspenso href={`/produtos/${id}`} icone="produtos">Ver cadastro</LinkSuspenso>
    </Suspenso>
  );
}
