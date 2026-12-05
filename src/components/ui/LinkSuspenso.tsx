"use client";

import Link from "@/components/Link";
import Icone from "@/components/Icone";

/**
 * Link de menu suspenso (para usar dentro de Suspenso em componentes de servidor).
 *
 * É montado no navegador de propósito: cada linha das listas tem um menu ⋮ com vários destes, e o servidor mandava
 * o desenho inteiro de cada um (classes e ícone) em todas as linhas. Assim vai só o destino, o ícone e o texto.
 */
export default function LinkSuspenso({ href, icone, children }: { href: string; icone?: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="flex items-center gap-2 px-3 py-[7px] hover:bg-slate-100">
      {icone && <Icone nome={icone} size={15} />} {children}
    </Link>
  );
}
