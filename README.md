# CliniPay · Pré-aprovação em várias financeiras

> 🇧🇷 Português · [🇺🇸 English](README.en.md)

[![CI](https://github.com/micaelcf/clinipay/actions/workflows/ci.yml/badge.svg)](https://github.com/micaelcf/clinipay/actions/workflows/ci.yml)

A clínica preenche o cadastro do paciente uma vez; o backend consulta **4 financeiras simuladas em paralelo**, mostra cada resposta **ao vivo** e, em até **10 s**, segue com o que voltou. O paciente compara as ofertas (Tabela Price) e escolhe uma.

![A jornada: cadastro, pré-aprovação ao vivo, ofertas e escolha](docs/assets/journey.gif)

## Sumário

[Como rodar](#como-rodar) · [Arquitetura](#arquitetura) · [Consulta em paralelo](#consulta-em-paralelo-e-prazo-de-10-s) · [Status ao vivo](#status-ao-vivo-por-que-sse) · [Banco](#modelo-de-dados) · [Decisões e trade-offs](#decisões-e-trade-offs) · [Testes](#testes) · [Fora do escopo e próximos passos](#o-que-ficou-de-fora-e-próximos-passos) · [Uso de IA](#como-usei-ia)

## Como rodar

Precisa só de **Bun 1.4** e **Podman** (ou Docker) com compose. Um comando:

```bash
bun run up
```

Ele instala as dependências (sem custo quando já estão), cria o `.env.local` como cópia do `.env.example` se ele não existir (nunca reescreve um existente) e sobe Postgres + Caddy + migrações + app + worker.

Abra **https://clinipay.localhost:8443**. Na primeira vez, o `up` instala a CA local do Caddy no seu usuário (o Windows/macOS pede uma confirmação). O `up` imprime a URL do backoffice e as credenciais de dev (`operador` / `clinipay123`).

| Comando                        | O que faz                                                                    |
| ------------------------------ | ---------------------------------------------------------------------------- |
| `bun run up --prod`            | Mesma stack em modo produção (imagem buildada, atrás do Caddy)               |
| `bun run doctor`               | Diagnóstico sem alterar nada (dependências, `.env.local`, portas, CA, banco) |
| `bun run down`                 | Para os containers **sem apagar dados**                                      |
| `bun run prune`                | Reset local completo (apaga o volume do banco)                               |
| `bunx vp test` / `bun run e2e` | Testes unitários + integração / E2E no navegador                             |

**Cenários forçados:** no passo _Financeiro_, o campo **Cenário de simulação** força `Todas aprovam`, `Duna falha`, `Duna estoura o tempo` ou `Nenhuma aprova` (ligado em dev por `SIMULATION_CONTROLS=true`).

## Arquitetura

```mermaid
flowchart LR
    B["🌐 Navegador<br/>React + TanStack Router"] -->|HTTPS| C["🔒 Caddy<br/>clinipay.localhost:8443"]
    C --> A["⚙️ App<br/>TanStack Start + API Elysia"]
    A <-->|"SQL · LISTEN/NOTIFY"| P[("🐘 Postgres<br/>dados + filas pg-boss")]
    W["🛠️ Worker<br/>pg-boss"] <-->|jobs| P
    W -->|"HTTP · 4 em paralelo"| S["🏦 Financeiras simuladas<br/>Aurora · Boreal · Cedro · Duna"]
    A -. "SSE: snapshots" .-> B
```

- **Um banco, sem Redis:** as filas (pg-boss) vivem no próprio Postgres, e os jobs são criados **na mesma transação** da consulta.
- **API única:** o front consome só a API (sem SSR), com cliente tipado (Eden). O contrato completo está na [referência da API](docs/API.md).
- **Financeiras atrás de adapters:** as 4 simulações rodam como rotas HTTP do backend, com uma interface comum; trocar por uma integração real muda só o adapter.

## Consulta em paralelo e prazo de 10 s

![Consulta em paralelo com prazo de 10 s](docs/assets/fan-out.gif)

```mermaid
stateDiagram-v2
    direction LR
    [*] --> PENDING: POST /consultations (202)
    PENDING --> APPROVED: aprova
    PENDING --> REFUSED: recusa
    PENDING --> UNAVAILABLE: erro 500 / circuit breaker / desligada
    PENDING --> UNAVAILABLE: prazo de 10 s (job de finalização)
    APPROVED --> [*]
    REFUSED --> [*]
    UNAVAILABLE --> [*]
```

- O `POST` responde **na hora** (`202 {id}`); cada financeira é um job próprio, então uma lenta não segura as outras.
- O prazo é um **job agendado** para `criação + 10 s` (sobrevive a restart) e a leitura também finaliza se o prazo já passou.
- **Sem retry** dentro dos 10 s; um **circuit breaker** por financeira e um **liga/desliga** no backoffice protegem a jornada.
- Dá para escolher uma oferta **assim que ela chega**; financeiras que respondem depois da escolha (ainda no prazo) são registradas sem mudar a escolha. No fim do prazo, a chamada que não respondeu é cortada e a financeira aparece como indisponível.
- **Ninguém aprovou?** A tela explica cada motivo sem expor regras internas e sugere **simular com um valor menor** (nova consulta, mesmo paciente).

## Status ao vivo: por que SSE

![Status ao vivo via SSE](docs/assets/live-updates.gif)

| Opção      | Por que sim / não                                                                                  |
| ---------- | -------------------------------------------------------------------------------------------------- |
| **SSE** ✅ | O fluxo é só servidor → navegador; HTTP comum, reconexão nativa, passa pelo proxy sem configuração |
| Polling    | Simples, mas atrasa ou desperdiça requisições; entra como **fallback** quando o SSE não passa      |
| WebSocket  | Bidirecional sem necessidade; mais infraestrutura para o mesmo resultado                           |

Cada conexão começa com o **snapshot completo**; o `NOTIFY` do Postgres só avisa "releia"; uma releitura a cada **2 s** cobre um aviso perdido; a queda de conexão reconecta com **backoff** (0,5 → 1 → 2 → 4 s). Recarregar a página reconstrói tudo a partir da URL da consulta.

**Fallback para polling:** se duas conexões seguidas falham, se uma conexão passa 3 s sem o primeiro snapshot (um proxy que segura o stream) ou se a consulta passa 2 s do prazo sem fechar, a tela lê `GET /consultations/:id` a cada 2 s e avisa "Conexão ao vivo instável". Quando o SSE volta, o polling para; uma leitura que já estava a caminho é descartada para não voltar a um estado antigo.

## Páginas de erro

Erros de carregamento caem no _error boundary_ do TanStack Router (`defaultErrorComponent` e `defaultNotFoundComponent`). A página mostra o **status HTTP real** (404, 429, 503…), explica em português o que houve e oferece **Tentar de novo** quando faz sentido: o botão chama `router.invalidate()`, que refaz os loaders (um `reset()` sozinho só redesenharia o erro). No backoffice, o erro aparece dentro do próprio layout. E os números do status são interativos: giram ao abrir, acompanham o mouse e dá para clicar até virar 200.

## Modelo de dados

```mermaid
erDiagram
  consultation {
    uuid id PK
    uuid patient_id
    text idempotency_key
    text request_hash
    bigint monthly_income_cents
    bigint treatment_amount_cents
    date birthdate
    smallint age_years
    simulation_scenario simulation_scenario
    quote_status quote_status
    timestamp_with_time_zone deadline_at
    timestamp_with_time_zone settled_at
    uuid chosen_offer_id
    timestamp_with_time_zone chosen_at
    timestamp_with_time_zone created_at
  }
  lender_attempt {
    uuid id PK
    uuid consultation_id
    lender_code lender
    simulation_scenario simulation_scenario
    attempt_status status
    attempt_reason reason
    bigint approved_cents
    numeric76 monthly_rate
    bigint max_approvable_cents
    boolean breaker_probe
    timestamp_with_time_zone created_at
    timestamp_with_time_zone picked_at
    timestamp_with_time_zone called_at
    timestamp_with_time_zone settled_at
    integer latency_ms
  }
  lender_setting {
    lender_code lender PK
    boolean enabled
    timestamp_with_time_zone updated_at
  }
  lender_switch_log {
    uuid id PK
    lender_code lender
    boolean enabled
    text actor
    timestamp_with_time_zone created_at
  }
  offer {
    uuid id PK
    uuid attempt_id
    uuid consultation_id
    lender_code lender
    bigint approved_cents
    bigint requested_cents
    numeric76 monthly_rate
    smallint term_months
    bigint installment_cents
    bigint total_cents
    timestamp_with_time_zone created_at
  }
  patient {
    uuid id PK
    bytea cpf_hmac
    bytea cpf_ciphertext
    smallint cpf_key_version
    text full_name
    date birthdate
    text phone
    timestamp_with_time_zone created_at
    timestamp_with_time_zone updated_at
    text address_cep
    text address_street
    text address_number
    text address_complement
    text address_neighborhood
    text address_city
    text address_state
    text email
  }
  request_throttle {
    uuid id PK
    bytea ip_hmac
    text route
    smallint status_code
    text error_code
    timestamp_with_time_zone created_at
  }
  consultation }o--o| offer : "chosen_offer_id -> id"
  consultation }o--|| patient : "patient_id -> id"
  lender_attempt }o--|| consultation : "consultation_id -> id"
  offer }o--|| lender_attempt : "attempt_id -> id"
  offer }o--|| consultation : "consultation_id -> id"
```

Dinheiro em **centavos inteiros**; a parcela usa a **Tabela Price** com arredondamento _half-up_ no serviço de preço. O **CPF** fica cifrado (AES-256-GCM) com um índice HMAC para busca; respostas públicas não carregam CPF nem outros dados pessoais.

## Decisões e trade-offs

| Decisão                                           | Ganho                                           | Custo                                                       |
| ------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------- |
| Filas no Postgres (pg-boss), worker separado      | Uma infra a menos; jobs atômicos com a consulta | Mais carga no banco; dois processos                         |
| Prazo como job agendado                           | Sobrevive a restart e a worker lento            | Mais uma peça para testar (corridas cobertas)               |
| Sem retry nas financeiras                         | Prazo previsível de 10 s                        | Uma falha pontual vira "indisponível"                       |
| `Idempotency-Key` por envio                       | Duplo clique / retry de rede não duplica        | Duas abas = duas consultas (limitado a 5/24 h por paciente) |
| Sem SSR; front só via API                         | Um contrato só, pronto para app nativo          | Primeira pintura depende do JS                              |
| Paginação _offset_ no backoffice                  | Simples e suficiente neste volume               | Pior que _keyset_ em tabelas enormes                        |
| Rascunho do cadastro em `sessionStorage` (30 min) | Recarregar não perde nada                       | Num computador compartilhado, fica legível até 30 min       |
| TypeBox em tudo (API, formulário, env)            | Uma fonte de verdade para validação e tipos     | Menos comum que zod                                         |

## Testes

```mermaid
flowchart LR
    U["Unitários<br/>CPF · Price · ordenação · formulário"] --> I["Integração (Postgres real)<br/>prazo · falhas · corridas · idempotência"]
    I --> E["E2E (Playwright)<br/>jornada · cenários · teclado · backoffice"]
```

- **274 testes** unitários e de integração (Vitest, Postgres real, sem _factories_) + **81** E2E no navegador.
- Cobrem o que pode quebrar: dígitos do CPF, centavos da Price, financeira que não responde, erro 500, finalizador correndo contra worker atrasado, dupla escolha simultânea, SSE bloqueado caindo para polling, CPF fora das respostas públicas e da URL.
- **CI no GitHub Actions:** todo PR para a `main` roda formatação, lint, tipos e build; unitários + integração num Postgres de verdade; o E2E inteiro contra a stack do próprio `bun run up`; e os specs de proxy contra o `bun run up --prod`. A `main` só recebe PR, com os quatro checks verdes.
- **Também incluído:** retomar após recarregar · acessibilidade de teclado e leitor de tela · logs e métricas por financeira (backoffice)

## O que ficou de fora e próximos passos

- **Deploy público:** VPS com HTTPS real; o `vp run deploy` já existe e roda no próprio servidor, faltam domínio e máquina.
- **Ajustar o circuit breaker da Duna:** hoje ele dispara em ~7% das janelas normais; subir o limiar ou não contar _timeouts_.
- **Observabilidade:** os logs já saem em JSON (tslog); falta exportar métricas e traços por financeira (OpenTelemetry).
- **Autenticação de verdade (Better Auth):** o backoffice tem um operador só, por variável de ambiente, e o cookie vale até expirar.
- **Integrações reais com financeiras e webhooks:** trocar os adapters simulados por APIs reais e receber respostas assíncronas por webhook.

Fora do escopo por decisão: etapas pós-escolha (contrato, pagamento) e retentativas nas financeiras.

## Como usei IA

Construí o projeto em par com um agente de IA ([oh-my-pi](https://github.com/can1357/oh-my-pi), modelo Claude), numa única sessão de ~30 h. Eu decidi stack, escopo e regras; o agente propôs alternativas, escreveu o código e os testes, e auditou o próprio trabalho.

Nada disso foi aleatório nem feito com prompts soltos: usei um _harness_ open source, feito por mim, que conduz as decisões, as perguntas e respostas, a montagem da spec, a implementação em paralelo e a forma como a IA testa e confere o próprio trabalho: [ef-harness](https://github.com/micaelcf/ef-harness) (se gostar, deixe uma estrela ⭐).

```mermaid
flowchart LR
    G["🔥 Grill<br/>30 rodadas de perguntas"] --> D["📄 RFC + PRD"]
    D --> C["🔎 Discovery<br/>contratos + 247 checks"]
    C --> S["🧩 Implementação<br/>em fatias, com subagentes"]
    S --> A["🛡️ 3 auditorias adversariais<br/>FAIL → FAIL → PASS"]
    A --> H["📘 Referência da API<br/>checada 3×"]
```

```mermaid
pie title Quem decidiu (95 decisões)
    "Eu" : 47
    "Eu pedi, o agente desenhou" : 13
    "O agente recomendou, eu aceitei" : 18
    "O agente (implementação e auditoria)" : 17
```

- **Eu decidi:** stack (TanStack Start, Elysia, Bun, Vite+, TypeBox, pg-boss no lugar de Redis), Podman/Docker com um comando, comandos de ops sem conexão remota, sem SSR, regras centralizadas no domínio, circuit breaker + liga/desliga, testes em Postgres real, paginação _offset_ e a UX do cadastro (validação no _blur_, revisão, botões, tema); e os bugs que achei testando à mão.
- **Eu pedi, o agente desenhou:** rascunho em `sessionStorage`, HTTPS local com confiança automática, `vp run down`, acesso ao backoffice.
- **O agente recomendou, eu aceitei:** SSE com snapshot, um job por financeira + finalizador, sem retry, criptografia só do CPF, URL de capacidade sem PII.
- **O agente decidiu sozinho:** centavos inteiros com _half-up_, `Idempotency-Key`, LISTEN antes do snapshot + releitura de 2 s, e as correções das auditorias (vazamentos de dados, dev server exposto na rede).

## Documentação

[Referência da API](docs/API.md) · [Proteção do CPF (visual)](docs/cpf-protection.html)
