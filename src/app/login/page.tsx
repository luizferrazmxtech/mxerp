import { redirect } from "next/navigation";
import { usuarioAtual } from "@/lib/auth/atual";
import FormLogin from "./FormLogin";
import PrimeiroAdmin from "./PrimeiroAdmin";
import MolduraLogin from "./MolduraLogin";
import { prisma } from "@/lib/db";

export const dynamic = "force-dynamic";
export const metadata = { title: "Entrar" };

/** Tela de entrada. Depois da senha vem o código do Google Authenticator (/login/2fa). */
export default async function Login({ searchParams }: { searchParams: Promise<{ voltar?: string; motivo?: string }> }) {
  if (await usuarioAtual()) redirect("/");
  const { voltar, motivo } = await searchParams;
  const primeiro = (await prisma.usuario.count()) === 0;
  return (
    <MolduraLogin>
      {motivo === "inatividade" && (
        <p className="mb-4 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">Você foi desconectado depois de 1 hora sem uso. Entre de novo para continuar.</p>
      )}
      {primeiro ? <PrimeiroAdmin /> : <FormLogin voltar={voltar ?? "/"} />}
    </MolduraLogin>
  );
}
