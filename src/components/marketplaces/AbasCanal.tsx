"use client";

import { usePathname } from "next/navigation";
import Link from "@/components/Link";
import Icone from "@/components/Icone";

/** Faixa com as telas de um marketplace (o menu lateral mostra só um item por marketplace, para não crescer demais). */
export default function AbasCanal({ nome, icone, raiz, abas }: { nome: string; icone: string; raiz: string; abas: { href: string; rotulo: string; icone: string }[] }) {
  const caminho = usePathname();
  const ativa = (href: string) => (href === raiz ? caminho === raiz : caminho === href || caminho.startsWith(`${href}/`));
  return (
    <nav className="no-print -mx-4 -mt-1 mb-3 flex flex-wrap items-center gap-1 border-b border-slate-100 px-4 pb-2 text-[12px] md:-mx-5 md:px-5">
      <span className="mr-2 flex items-center gap-1 font-semibold text-slate-700"><Icone nome={icone} size={14} /> {nome}</span>
      {abas.map((a) => (
        <Link key={a.href} href={a.href} className={`flex items-center gap-1 rounded px-2 py-1 ${ativa(a.href) ? "bg-slate-800 text-white" : "text-slate-600 hover:bg-slate-100"}`}>
          <Icone nome={a.icone} size={13} /> {a.rotulo}
        </Link>
      ))}
    </nav>
  );
}
