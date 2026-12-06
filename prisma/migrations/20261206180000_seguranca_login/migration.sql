-- Verificação em duas etapas (Google Authenticator) obrigatória, saída por inatividade e tentativas de login no banco
ALTER TABLE "Usuario" ADD COLUMN "totpSegredo" TEXT,
  ADD COLUMN "totpAtivo" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "totpUltimoPasso" INTEGER,
  ADD COLUMN "totpRecuperacao" TEXT[] DEFAULT ARRAY[]::TEXT[];
-- sessões já abertas ficam sem o segundo fator: no próximo clique cada pessoa cadastra ou confirma o código
ALTER TABLE "Sessao" ADD COLUMN "segundoFator" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "ultimoUso" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE TABLE "TentativaLogin" (
    "chave" TEXT NOT NULL,
    "n" INTEGER NOT NULL,
    "ate" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TentativaLogin_pkey" PRIMARY KEY ("chave")
);
