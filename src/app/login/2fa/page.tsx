import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { usuarioAtual } from "@/lib/auth/atual";
import { COOKIE, sessaoPendente } from "@/lib/auth/sessao";
import MolduraLogin from "../MolduraLogin";
import { DigitarCodigo } from "./Forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Verificação em duas etapas" };

/**
 * Segunda etapa da entrada, só para quem ativou o Google Authenticator em Minha senha (é opcional): digita o código
 * do aplicativo ou um código de recuperação.
 */
export default async function DoisFatores({ searchParams }: { searchParams: Promise<{ voltar?: string }> }) {
  if (await usuarioAtual()) redirect("/");
  const s = await sessaoPendente((await cookies()).get(COOKIE)?.value);
  if (!s || !s.usuario.totpAtivo || !s.usuario.totpSegredo) redirect("/login");
  const voltar = (await searchParams).voltar ?? "/";
  return <MolduraLogin><DigitarCodigo voltar={voltar} nome={s.usuario.nome} /></MolduraLogin>;
}
