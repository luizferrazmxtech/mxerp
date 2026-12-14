# Amazon no MXERP

Usa o mesmo motor do TikTok Shop (`src/lib/marketplaces/motor`), com o adaptador `src/lib/marketplaces/amazon/amazon.ts`
(Selling Partner API).

- **Pedido pago** (Não enviado / Enviado) vira venda no MXERP: baixa o estoque e lança a conta a receber com vencimento
  previsto para o repasse (padrão 21 dias, ajustável). Pedido Pendente espera; Cancelado antes do repasse cancela a venda.
- **Repasse**: quando a Amazon transfere um grupo de repasse para o banco, a conta de cada pedido do grupo é baixada na
  conta "Amazon" e a diferença (comissão, frete DBA/FBA, promoções) vira despesa paga em "Tarifas de marketplace".
- **Anúncios** (pelo SKU): importar, ligar ao produto, análise de margem, mudar preço, enviar estoque e pausar, tudo com
  confirmação. Pausar tira a oferta (a Amazon não tem pausa) e reativar devolve o último preço.
- **Promoções**: preço promocional com data de início e fim, com a margem simulada antes de criar.

## O que a API da Amazon não deixa fazer (ou não vale a pena)

- Publicar produto novo: o cadastro exige o formulário completo do tipo de produto. Cadastre na Seller Central e importe.
- Mensagens com o comprador: só modelos fixos. Use a Central de mensagens da Seller Central.
- Avaliações, devoluções e visitas: trate na Seller Central. Reembolso depois do repasse: lance a devolução à mão.
- Avisos na hora: a Amazon só avisa por fila da AWS. O MXERP busca de hora em hora.
- Nome do comprador: só com o papel de dados restritos (PII) no app; sem ele, o cliente fica "Comprador Amazon".

## 1. Criar o app (uma vez, com o usuário principal da conta)

1. Seller Central › **Apps e serviços › Desenvolver apps**. Na primeira vez, preencha o perfil de desenvolvedor
   escolhendo **desenvolvedor privado** (app só para a sua loja). A Amazon pode levar alguns dias para aprovar.
2. **Adicionar novo cliente de app**: nome MXERP, tipo **SP API**, e marque os papéis **Pedidos** (Inventory and Order
   Tracking), **Finanças e contabilidade**, **Listagens de produtos** e **Preços**. Não precisa de ARN nem URL.
3. Em **Credenciais LWA › Exibir**, copie o **Client ID** e o **Client Secret**.
4. Copie o **ID do vendedor (token de comerciante)**: Configurações › Informações da conta › Seu token de comerciante.

## 2. Configurar no MXERP

Vendas › Marketplaces › Amazon (só o administrador, na empresa que vende na Amazon):

1. Cole Client ID, Client Secret e o ID do vendedor. Defina **Pedidos a partir de** e confira a comissão (padrão 12%,
   troque pela da categoria dos seus produtos) e os outros custos. Salve.
2. Clique em **Abrir a Seller Central**, no seu app clique em **Autorizar app** e copie o **token de atualização**
   (começa com `Atzr|`). Cole em "Concluir conexão".
3. Clique em **Sincronizar agora** e depois em Anúncios › **Importar anúncios**.

Tudo foi testado com uma Amazon simulada (`tests/amazon.test.ts`). Na primeira conexão real, confira um repasse com o
relatório de pagamentos da Seller Central.
