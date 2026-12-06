import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import QRCode from "qrcode";
import { prisma } from "@/lib/db";
import { usuarioAtual } from "@/lib/auth/atual";
import { COOKIE, sessaoPendente } from "@/lib/auth/sessao";
import { enderecoOtpauth, gerarSegredo } from "@/lib/auth/totp";
import { cifrar, decifrar } from "@/lib/seguranca/segredos";
import MolduraLogin from "../MolduraLogin";
import { CadastrarApp, DigitarCodigo } from "./Forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Verificação em duas etapas" };

/**
 * Segunda etapa da entrada, obrigatória para todos: quem já cadastrou digita o código do Google Authenticator;
 * no primeiro acesso a tela mostra o QR code para cadastrar o aplicativo.
 */
export default async function DoisFatores({ searchParams }: { searchParams: Promise<{ voltar?: string }> }) {
  if (await usuarioAtual()) redirect("/");
  const s = await sessaoPendente((await cookies()).get(COOKIE)?.value);
  if (!s) redirect("/login");
  const voltar = (await searchParams).voltar ?? "/";
  const u = s.usuario;
  if (u.totpAtivo && u.totpSegredo) {
    return <MolduraLogin><DigitarCodigo voltar={voltar} nome={u.nome} /></MolduraLogin>;
  }
  // o segredo fica guardado (cifrado) até a confirmação: recarregar a tela não invalida o QR já lido
  let segredo = u.totpSegredo ? decifrar(u.totpSegredo) : null;
  if (!segredo) {
    segredo = gerarSegredo();
    await prisma.$executeRaw`UPDATE "Usuario" SET "totpSegredo" = ${cifrar(segredo)}, "totpAtivo" = false WHERE id = ${u.id}`;
  }
  const qr = await QRCode.toDataURL(enderecoOtpauth(segredo, u.email ?? u.nome), { margin: 1, width: 220 });
  return <MolduraLogin><CadastrarApp voltar={voltar} qr={qr} segredo={segredo.replace(/(.{4})/g, "$1 ").trim()} /></MolduraLogin>;
}
