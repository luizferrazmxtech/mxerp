import { NextResponse, type NextRequest } from "next/server";
import { COOKIE, usuarioDoToken } from "@/lib/auth/sessao";
import { comPapelDaLoja } from "@/lib/auth/papelLoja";
import { acaoDaArea, podeAcessar } from "@/lib/auth/permissoes";
import { acoesLiberadas, type ChaveAcao } from "@/lib/auth/permissoesAcao";
import { COOKIE_CLIENTE, clienteDoToken } from "@/lib/portal/sessao";
import { licencaAtual } from "@/lib/licenca/licenca";

/** Área do Cliente: telas que abrem sem login do cliente. */
const PORTAL_LIVRES = ["/area-cliente/entrar", "/area-cliente/esqueci", "/area-cliente/logo"];

/** Área do Cliente (/area-cliente): sessão própria do cliente, nunca a dos funcionários. */
async function portal(req: NextRequest, caminho: string) {
  const cabecalhos = new Headers(req.headers);
  cabecalhos.set("x-mx-portal", "1"); // o layout raiz não desenha o menu do ERP
  const seguir = () => NextResponse.next({ request: { headers: cabecalhos } });
  if (caminho === "/area-cliente/logo") return seguir();
  // sistema bloqueado pela Central (mensalidade em atraso): o portal do cliente final também para
  const licenca = await licencaAtual();
  if (licenca?.situacao === "BLOQUEADO") return new NextResponse("Área do Cliente indisponível no momento. Fale com a empresa.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  if (PORTAL_LIVRES.includes(caminho) || caminho.startsWith("/area-cliente/senha/")) return seguir();
  if (await clienteDoToken(req.cookies.get(COOKIE_CLIENTE)?.value)) return seguir();
  if (caminho.startsWith("/area-cliente/arquivos/")) return new NextResponse("Entre na Área do Cliente", { status: 401 });
  const url = new URL("/area-cliente/entrar", req.url);
  if (caminho !== "/area-cliente") url.searchParams.set("voltar", caminho + req.nextUrl.search);
  return NextResponse.redirect(url);
}

/** Toda página, ação e API exige login, menos a tela de login, a rota do agendador e o webhook do Inter (que têm senha própria). */
const LIVRES = ["/login", "/login/2fa", "/api/saude", "/api/inter/sincronizar", "/api/contratos/processar", "/api/dfe/sincronizar", "/api/frete/sincronizar", "/api/pagseguro/sincronizar", "/api/contador/processar", "/api/openfinance/sincronizar", "/api/agenda/sincronizar", "/api/mercadolivre/sincronizar", "/api/shopee/sincronizar", "/api/marketplaces/sincronizar", "/api/conciliacao/aviso", "/api/relatorios/resumo", "/api/desempenho", "/api/central/nfse", "/api/central/danfse"];

export async function middleware(req: NextRequest) {
  // Next 15.5 com middleware em Node: o corpo é copiado para o middleware e devolvido à rota sem esperar a cópia
  // terminar. Num envio de arquivo de mais de ~2 MB a rota lia o corpo pela metade e o arquivo sumia do formulário
  // ("Escolha o arquivo .zip"). Ler a cópia até o fim aqui garante que o corpo inteiro chegou antes de seguir.
  if (req.body && (req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) await req.arrayBuffer().catch(() => null);
  const caminho = req.nextUrl.pathname;
  if (caminho === "/area-cliente" || caminho.startsWith("/area-cliente/")) return portal(req, caminho);
  if (LIVRES.includes(caminho) || caminho.startsWith("/api/inter/webhook/") || caminho.startsWith("/api/contador/arquivo/") || caminho.startsWith("/api/mercadolivre/notificacoes/") || caminho.startsWith("/api/shopee/notificacoes/") || /^\/api\/marketplaces\/[^/]+\/notificacoes\//.test(caminho) || caminho.startsWith("/api/marketplaces/foto/") || ["/proposta/", "/cobranca/", "/compra/", "/cotacao/", "/marca/"].some((p) => caminho.startsWith(p))) return NextResponse.next(); // links públicos (proposta, cobrança, compra e cotação) e o logo (tela de login)
  const api = caminho.startsWith("/api/");
  // conta como uso da pessoa (para a saída por inatividade): abrir tela, gravar e o aviso de "mexeu na tela".
  // Pré-carregamento de links e chamadas automáticas de /api (consultas em segundo plano) não contam.
  const prefetch = !!req.headers.get("next-router-prefetch") || req.headers.get("purpose") === "prefetch";
  const atividade = caminho === "/api/sessao/ativo" || (!api && !prefetch);
  const doToken = await usuarioDoToken(req.cookies.get(COOKIE)?.value, { atividade });
  // papel da empresa selecionada (um usuário pode ser gerente numa empresa e atendente em outra)
  const usuario = doToken ? await comPapelDaLoja(doToken, req.cookies.get("mxerp_loja")?.value) : null;
  if (!usuario) {
    if (api) return NextResponse.json({ erro: "faça login" }, { status: 401 });
    const url = new URL("/login", req.url);
    if (caminho !== "/") url.searchParams.set("voltar", caminho + req.nextUrl.search);
    return NextResponse.redirect(url);
  }
  // mensalidade da revenda em atraso (só quando o sistema é de um cliente da Central): bloqueado não entra
  const licenca = await licencaAtual();
  if (licenca?.situacao === "BLOQUEADO" && caminho !== "/licenca") {
    if (api || req.method !== "GET") return NextResponse.json({ erro: licenca.mensagem ?? "Sistema bloqueado" }, { status: 402 });
    return NextResponse.redirect(new URL("/licenca", req.url));
  }
  // "só leitura" é barrado na gravação do banco (extensão em src/lib/db.ts), para a consulta e a troca de loja seguirem
  // áreas decididas por permissão por ação (ex.: Relatórios) consultam Usuários › Permissões
  const acao = acaoDaArea(caminho);
  const acoes = acao && usuario.papel !== "ADMIN" ? await acoesLiberadas(usuario.papel, [acao as ChaveAcao]) : undefined;
  if (!podeAcessar(usuario.papel, caminho, acoes)) {
    if (api || req.method !== "GET") return NextResponse.json({ erro: "sem permissão" }, { status: 403 });
    return NextResponse.redirect(new URL("/?negado=1", req.url));
  }
  return NextResponse.next();
}

export const config = {
  runtime: "nodejs",
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
