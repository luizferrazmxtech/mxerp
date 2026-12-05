"use client";

import NextLink, { useLinkStatus } from "next/link";
import { useEffect, type ComponentProps } from "react";
import { navegando } from "@/lib/ui/navegando";

/** Enquanto o clique neste link espera a próxima tela, acende a faixa do topo (ProgressoNavegacao). Não desenha nada. */
function Pendente() {
  const { pending } = useLinkStatus();
  useEffect(() => (pending ? navegando.entrar() : undefined), [pending]);
  return null;
}

/**
 * Link do sistema: igual ao do Next, mas sem a busca antecipada (prefetch) e avisando a faixa do topo enquanto a
 * próxima tela carrega.
 *
 * O Next pede ao servidor, em segundo plano, cada link que aparece na tela. Como as telas do sistema são montadas
 * na hora (dados do banco), essa busca não adianta a navegação e só custa: uma lista de 20 vendas disparava 46
 * pedidos extras ao servidor (cliente, ver, editar e financeiro de cada linha, mais o menu), cada um conferindo a
 * sessão no banco. Era 3 a 4 vezes o trabalho da tela em si, e o clique do usuário ficava na fila atrás deles.
 * Quem quiser a busca antecipada num link específico passa `prefetch`.
 *
 * É componente do navegador ("use client") de propósito: a tela manda um elemento só por link, do mesmo tamanho
 * de antes (com o aviso como filho separado, uma lista de OS crescia 10 KB).
 */
export default function Link({ prefetch = false, children, ...props }: ComponentProps<typeof NextLink>) {
  return (
    <NextLink prefetch={prefetch} {...props}>
      {children}
      <Pendente />
    </NextLink>
  );
}
