import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

const URL = "postgresql://mxerp:mxerp@localhost:5432/mxerp_test?schema=public";
process.env.DATABASE_URL = URL;

const { prisma } = await import("@/lib/db");
const { criarSessao, usuarioDoToken, sessaoPendente, confirmarSegundoFator, autenticar, INATIVIDADE_MS } = await import("@/lib/auth/sessao");
const { hashSenha } = await import("@/lib/auth/senha");
const totp = await import("@/lib/auth/totp");

const memoria = () => (globalThis as unknown as { __mxSessoes: { mapa: Map<string, { ultimoUso: number }>; pausaAte: number } }).__mxSessoes;
const passarPausa = () => { memoria().pausaAte = 0; };

beforeAll(() => {
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: URL }, stdio: "ignore" });
});

describe("códigos do Google Authenticator (TOTP)", () => {
  // RFC 6238, apêndice B: segredo ASCII "12345678901234567890", SHA1; os 6 últimos dígitos dos códigos de 8
  const segredo = totp.base32(Buffer.from("12345678901234567890"));
  it("bate com os vetores da RFC", () => {
    expect(totp.codigoDoPasso(segredo, Math.floor(59 / 30))).toBe("287082");
    expect(totp.codigoDoPasso(segredo, Math.floor(1111111109 / 30))).toBe("081804");
    expect(totp.codigoDoPasso(segredo, Math.floor(2000000000 / 30))).toBe("279037");
    expect(totp.deBase32(segredo).toString()).toBe("12345678901234567890");
  });

  it("aceita o intervalo vizinho, recusa código usado de novo e código errado", () => {
    const agora = 1_765_000_000_000;
    const passo = totp.passoAtual(agora);
    const anterior = totp.codigoDoPasso(segredo, passo - 1);
    expect(totp.conferirCodigo(segredo, anterior, null, agora)).toBe(passo - 1);
    expect(totp.conferirCodigo(segredo, anterior, passo - 1, agora)).toBeNull(); // já usado
    expect(totp.conferirCodigo(segredo, totp.codigoDoPasso(segredo, passo - 3), null, agora)).toBeNull(); // velho demais
    expect(totp.conferirCodigo(segredo, "12345", null, agora)).toBeNull();
    const atual = totp.codigoDoPasso(segredo, passo);
    expect(totp.conferirCodigo(segredo, `${atual.slice(0, 3)} ${atual.slice(3)}`, null, agora)).toBe(passo);
  });

  it("códigos de recuperação: guardados só como hash, com ou sem traço", () => {
    const { codigos, hashes } = totp.gerarCodigosRecuperacao();
    expect(codigos).toHaveLength(8);
    expect(totp.pareceRecuperacao(codigos[0])).toBe(true);
    expect(hashes).toContain(totp.hashRecuperacao(codigos[0].replace("-", "").toUpperCase()));
    expect(totp.pareceRecuperacao("123456")).toBe(false);
  });
});

describe("sessão: segundo fator e inatividade", () => {
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM "Usuario" WHERE email LIKE '%@seguranca.test'`);
    await prisma.$executeRawUnsafe(`DELETE FROM "TentativaLogin"`);
  });
  const novo = () => prisma.usuario.create({ data: { nome: "Caio", email: `caio${Date.now()}@seguranca.test`, senhaHash: "x" } });

  it("sessão só com a senha não abre o sistema até o código ser conferido", async () => {
    const u = await novo();
    const token = await criarSessao(u.id, "1.1.1.1");
    passarPausa();
    expect(await usuarioDoToken(token)).toBeNull();
    const s = await sessaoPendente(token);
    expect(s?.usuario.id).toBe(u.id);
    expect(s!.expira.getTime() - Date.now()).toBeLessThanOrEqual(10 * 60_000);
    await confirmarSegundoFator(s!.id);
    passarPausa();
    expect((await usuarioDoToken(token))?.id).toBe(u.id);
    expect(await sessaoPendente(token)).toBeNull();
  });

  it("1 hora sem uso derruba a sessão (e apaga do banco); uso marca o último uso", async () => {
    const u = await novo();
    const token = await criarSessao(u.id, null, { segundoFator: true });
    passarPausa();
    await prisma.$executeRawUnsafe(`UPDATE "Sessao" SET "ultimoUso" = now() - interval '50 minutes' WHERE "usuarioId" = '${u.id}'`);
    expect(await usuarioDoToken(token, { atividade: true })).not.toBeNull(); // 50 min: ainda vale, e o uso é marcado
    const [s] = await prisma.$queryRawUnsafe<{ ultimoUso: Date }[]>(`SELECT "ultimoUso" FROM "Sessao" WHERE "usuarioId" = '${u.id}'`);
    expect(Date.now() - s.ultimoUso.getTime()).toBeLessThan(10_000);

    await prisma.$executeRawUnsafe(`UPDATE "Sessao" SET "ultimoUso" = now() - interval '61 minutes' WHERE "usuarioId" = '${u.id}'`);
    for (const v of memoria().mapa.values()) v.ultimoUso = Date.now() - INATIVIDADE_MS - 60_000;
    expect(await usuarioDoToken(token)).toBeNull();
    expect(await prisma.sessao.count({ where: { usuarioId: u.id } })).toBe(0);
  });

  it("memória desatualizada (uso marcado em outro processo) não derruba quem está usando", async () => {
    const u = await novo();
    const token = await criarSessao(u.id, null, { segundoFator: true });
    passarPausa();
    expect(await usuarioDoToken(token)).not.toBeNull();
    for (const v of memoria().mapa.values()) v.ultimoUso = Date.now() - INATIVIDADE_MS - 60_000; // a memória acha que parou
    expect(await usuarioDoToken(token)).not.toBeNull(); // o banco diz que não
  });

  it("senhas erradas ficam no banco: 5 erros do mesmo IP bloqueiam, mesmo com a memória zerada", async () => {
    const u = await novo();
    await prisma.usuario.update({ where: { id: u.id }, data: { senhaHash: await hashSenha("senha-certa-1") } });
    for (let i = 0; i < 5; i++) expect(await autenticar(u.email!, "errada-123", "9.9.9.9")).toBeNull();
    expect(await prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT n FROM "TentativaLogin" WHERE chave = '${u.email}|9.9.9.9'`)).toEqual([{ n: 5 }]);
    await expect(autenticar(u.email!, "senha-certa-1", "9.9.9.9")).rejects.toThrow(/Muitas tentativas/);
    expect((await autenticar(u.email!, "senha-certa-1", "8.8.8.8"))?.id).toBe(u.id); // outro IP entra e zera o dele
  });
});
