import { NextResponse, type NextRequest } from "next/server";
import { COOKIE, DURACAO_MS } from "@/lib/auth/sessao";

/**
 * A tela avisa que a pessoa está mexendo nela (digitando num formulário longo, por exemplo, sem trocar de tela).
 * A entrada (middleware) já conferiu a sessão e marcou o último uso; aqui o cookie ganha mais 12 horas, senão ele
 * vencia 12 horas depois do login mesmo com a pessoa usando o sistema.
 */
export async function POST(req: NextRequest) {
  const res = NextResponse.json({ ok: true });
  const token = req.cookies.get(COOKIE)?.value;
  if (token) res.cookies.set(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: req.headers.get("x-forwarded-proto") === "https", path: "/", maxAge: DURACAO_MS / 1000 });
  return res;
}
