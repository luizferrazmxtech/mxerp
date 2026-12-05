import Link from "next/link";
import { prisma } from "@/lib/db";
import { ler } from "@/lib/config";
import { CLIENTE_ZERO } from "@/lib/clienteZero";
import { dominioBase } from "@/lib/consultaCnpj";
import { planosForm } from "@/lib/formCliente";
import { criarCliente } from "../../acoes";
import FormCliente from "@/components/FormCliente";
import { Pagina, Aviso } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function NovoCliente({ searchParams }: { searchParams: Promise<{ erro?: string }> }) {
  const { erro } = await searchParams;
  const planos = await prisma.plano.findMany({ where: { ativo: true }, orderBy: { valorMensal: "asc" } });
  // subdomínio sugerido no mesmo domínio da Central (central.mxtech.inf.br → cliente.mxtech.inf.br)
  const base = dominioBase((await ler("geral")).urlPublica, CLIENTE_ZERO.dominio);
  return (
    <Pagina titulo="Novo cliente" icone="clientes" trilha={[{ rotulo: "Clientes", href: "/clientes" }, { rotulo: "Adicionar" }]} sub="Ao salvar, a VPS cria o banco, o sistema e o HTTPS do cliente">
      {erro && <Aviso tipo="erro">{erro}</Aviso>}
      {planos.length === 0 ? <Aviso tipo="info">Cadastre um plano antes, em <Link className="sublinhado" href="/planos">Planos</Link>.</Aviso> : (
        <form action={criarCliente}>
          <FormCliente planos={planosForm(planos)} novo={{ dominioBase: base }} />
          <div className="flex gap-2"><button className="btn-marca">Criar cliente</button><Link className="btn-sec" href="/clientes">Cancelar</Link></div>
        </form>
      )}
    </Pagina>
  );
}
