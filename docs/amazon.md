# Amazon no MXERP

Usa o mesmo motor do TikTok Shop (`src/lib/marketplaces/motor`), com o adaptador `src/lib/marketplaces/amazon/amazon.ts`
(Selling Partner API).

- **Pedido pago** (Não enviado / Enviado) vira venda no MXERP: baixa o estoque e lança a conta a receber com vencimento
  previsto para o repasse (padrão 21 dias, ajustável). Pedido Pendente espera; Cancelado antes do repasse cancela a venda.
- **Repasse**: quando a Amazon transfere um grupo de repasse para o banco, a conta de cada pedido do grupo é baixada na
  conta "Amazon" e a diferença (comissão, frete DBA/FBA, promoções) vira despesa paga em "Tarifas de marketplace".
- **Anúncios** (pelo SKU): importar, ligar ao produto, análise de margem, mudar preço, enviar estoque e pausar, tudo com
  confirmação. Pausar tira a oferta (a Amazon não tem pausa) e reativar devolve o último preço.
- **Publicar produto** (Marketplaces › Amazon › Publicar):
  - Se o **EAN** do produto já existe no catálogo da Amazon, o MXERP cria só a sua oferta nesse anúncio (preço e
    estoque), sem formulário.
  - Produto próprio **sem EAN** (ex.: impressão 3D): antes, peça na Seller Central a **isenção de GTIN** (ou faça o
    Registro de Marca) para a sua marca e categoria. Depois, na tela, escolha o tipo de produto (o MXERP procura pelo
    título) e preencha só os campos obrigatórios que a Amazon pede para ele; título, marca, descrição, peso, medidas,
    fotos, preço e estoque vão sozinhos do cadastro.
  - Precisa de marca (campo extra "Marca"), foto e peso. As fotos vão por um link protegido do ERP (assinado), então
    publique pela tela no endereço https do sistema (ou defina `URL_PUBLICA` no .env).
  - O lote não publica na Amazon sozinho: o tipo de produto precisa ser escolhido.
- **Devoluções** (Atendimento): vêm do relatório de devoluções da Amazon (pedidos enviados por você), com um dia de
  atraso. A aprovação é na Seller Central; aqui você confere e confirma o lançamento da devolução na venda. Precisa
  do papel restrito **Envio direto ao consumidor** no app; sem ele, a aba fica vazia.
- **Visitas** (análise ganhando/perdendo): vêm do relatório de vendas e tráfego por SKU, com um dia de atraso. Só para
  marca registrada: precisa do papel **Brand Analytics** no app; sem ele, a análise usa só as vendas.
- **Promoções**: preço promocional com data de início e fim, com a margem simulada antes de criar.

## O que a API da Amazon não deixa fazer (ou não vale a pena)

- Mensagens com o comprador: só modelos fixos. Use a Central de mensagens da Seller Central.
- Avaliações: a Amazon não tem API para ler ou responder. Veja na Seller Central.
- Avisos na hora: a Amazon só avisa por fila da AWS. O MXERP busca de hora em hora.
- Nome do comprador: só com o papel de dados restritos (PII) no app; sem ele, o cliente fica "Comprador Amazon".

## 1. Criar o app (uma vez, com o usuário principal da conta)

1. Seller Central › **Apps e serviços › Desenvolver apps**. Na primeira vez, preencha o perfil de desenvolvedor
   escolhendo **desenvolvedor privado** (app só para a sua loja). A Amazon pode levar alguns dias para aprovar.
2. **Adicionar novo cliente de app**: nome MXERP, tipo **SP API**, e marque os papéis **Pedidos** (Inventory and Order
   Tracking), **Finanças e contabilidade**, **Listagens de produtos** e **Preços** (para visitas, **Brand Analytics**; para devoluções, **Envio direto ao
   consumidor**, que é restrito e a Amazon analisa). Não precisa de ARN nem URL.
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
