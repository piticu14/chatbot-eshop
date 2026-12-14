# Company AI Chatbot – Architecture and Implementation Proposal

> English translation of `ChatBot.md` (Czech original, unchanged). If the two differ, the Czech original wins.

**Status:** proposal for decision · **Date:** 26 Nov 2026

## 1. Project goal

Build an AI assistant on top of our own company data and integrate it into the existing Laravel admin. The chatbot should give relevant, verifiable answers, respect user permissions and, when needed, fetch current information from internal systems.

This document compares two variants: a quick MVP, and a custom solution aimed at building skills in Applied AI Engineering. We assume an internal assistant with logged-in users; this assumption must be confirmed.

## 2. Core concepts

- **LLM:** a language model that generates answers (Claude, GPT or a local model).
- **RAG (Retrieval-Augmented Generation):** finding relevant source material and passing it to the model when it answers. It is not model training.
- **Embeddings:** a vector representation of text for semantic search.
- **MCP (Model Context Protocol):** a standardised interface for AI access to tools and resources. It does not replace RAG or authorisation.
- **Tool calling:** controlled function calls, for example fetching order status from the Laravel API.

Documents and knowledge bases suit RAG; current structured data (orders, invoices, customers) suits authorised API tools. Both approaches can be combined.

## 3. Comparison of variants

| Criterion | A – quick MVP | B – custom AI solution |
|---|---|---|
| AI layer | Dify | Python + FastAPI |
| LLM | Claude API | Claude API, other models later |
| RAG | Configuration in Dify | Custom pipeline + Qdrant |
| MCP | Optional | Own server and client, if it adds value |
| Frontend | Existing UI / React + TypeScript | Existing UI / React + TypeScript |
| Backend | Existing Laravel | Existing Laravel |
| Working MVP | 1–3 working days | 2–4 weeks |
| Extended version | Depends on integrations | About 4–6 weeks |
| Learning value | AI integration and configuration | Design, development, evaluation and operation of AI systems |
| Operational complexity | Lower development effort, still own operations when self-hosting | Higher |

Estimates are an indicative range for one backend developer, assuming data and infrastructure are available. They are not a binding estimate for a production deployment, nor a measured result.

## 4. Frontend – recommendation for both variants

**Preferred technology for a new standalone interface: React + TypeScript + Vite.** Tailwind CSS and shadcn/ui can be used for components if they match the existing design. React has good tools for streaming chats, for example Vercel AI SDK UI (`useChat`). Vue also supports streaming and the AI SDK; React is not a precondition for a good AI solution.

If the current Laravel admin uses Vue, Livewire or another established technology, prefer keeping it. Do not introduce a second frontend framework just for the chatbot. The admin's actual frontend is not yet known.

The frontend must support history, progressive display of the answer, source citations, cancelling generation, error states and feedback. LLM provider keys never belong in the browser. Vercel AI SDK UI is optional: Laravel/FastAPI must implement a compatible streaming protocol, otherwise use a custom SSE client.

## 5. Variant A – Dify + Claude API

### Architecture

```mermaid
flowchart TD
    UI[Chat UI] --> L[Laravel: auth, RBAC, API]
    L --> D[Dify: Chatflow and RAG]
    D --> C[Claude API]
    D --> K[Knowledge base]
    D -. optional .-> T[Authorised company API]
```

### Stack

| Component | Technology |
|---|---|
| Application backend | Existing Laravel |
| AI platform | Dify, self-hosted Docker Compose or an approved cloud |
| LLM | Claude API |
| Embeddings and retrieval | Provider and storage supported by Dify |
| Frontend | Existing UI, or React + TypeScript |
| Monitoring | Laravel logs, Dify monitoring, cost metrics |

### Implementation

- [ ] Select a representative sample of company documents and test questions.
- [ ] Deploy Dify and set up secrets, network security and backups.
- [ ] Configure Claude and the embedding model; verify Czech and other required languages.
- [ ] Create the knowledge base; set up chunking and retrieval.
- [ ] Create the Chatflow with instructions, citations and refusal when sources are insufficient.
- [ ] Integrate the Dify chat API through Laravel (server-to-server).
- [ ] Map user identity and conversations; check data permissions before retrieval.
- [ ] Add the chat UI, streaming, tests and a pilot run.

### Benefits and limitations

Fast validation of usefulness, less custom AI code and ready-made knowledge-base management. The downside is less control over the pipeline and dependence on the platform. Before commercial use, check the current Dify licence, especially the terms for multi-user SaaS and distribution. Self-hosting Dify does not mean local inference: with the Claude API, the selected context is sent to the provider.

## 6. Variant B – custom AI solution

### Architecture

```mermaid
flowchart TD
    UI[Chat UI] --> L[Laravel: auth, RBAC, business logic]
    L --> P[Python / FastAPI: AI orchestration]
    P --> M[LLM provider adapter]
    M --> C[Claude API]
    M -. experiment .-> O[Ollama / local LLM]
    P --> R[RAG pipeline]
    R --> Q[Qdrant]
    P --> MC[MCP client / tool calling]
    MC --> MS[MCP server]
    MS --> A[Authorised Laravel API]
    S[Company documents] --> I[Ingestion worker]
    I --> Q
    P --> F[Tracing and evaluation]
```

### Stack

| Component | Technology | Phase |
|---|---|---|
| Backend | Laravel, existing SQL database | MVP |
| AI service | Python + FastAPI + Pydantic | MVP |
| LLM | Anthropic Python SDK | MVP |
| RAG | Custom pipeline without an agent framework | MVP |
| Vector DB | Qdrant | MVP |
| Embeddings | Sentence Transformers / FastEmbed or an approved API | MVP |
| Background jobs | Existing Laravel queue / Redis as needed | MVP |
| Hybrid retrieval | Dense + sparse search, RRF, reranking | Extension |
| MCP | Official MCP SDK, own server and client | Extension |
| Orchestration | LangGraph, only for more complex workflows | Extension |
| Local inference | Ollama, a suitable Qwen or other model | Experiment |
| Observability | Langfuse or OpenTelemetry | Extension |
| Evaluation | pytest, own dataset, optionally Ragas | From the start |
| Deployment | Docker, existing infrastructure / AWS | Depends on environment |

We choose Python for its learning value and access to the AI ecosystem, not out of technical necessity. The Laravel AI SDK supports agents, embeddings and streaming; a pure PHP variant is a valid compromise if a separate service does not bring enough value.

### RAG pipeline

1. Load and normalise documents, remove duplicates.
2. Chunk with metadata: `document_id`, `source`, `version`, permissions and possibly `tenant_id`.
3. Create embeddings and store them idempotently in Qdrant.
4. On a query, verify identity and permissions, and retrieve relevant chunks with mandatory ACL filters.
5. Optionally combine with lexical search and reranking.
6. Build the context with source identifiers, call the LLM, stream the answer and citations.
7. Verify citations, record operational metrics and update the index when a document changes or is deleted.

### MCP and current company data

Start with ordinary authorised functions, then implement MCP as an interoperable interface. Examples of read-only tools: `get_order_status`, `search_products`, `get_invoice_summary`. The names are only illustrative; the actual tools depend on the domain.

A Python MCP client can call a private MCP server without exposing it to the internet. The Claude API also offers a direct remote MCP connector; its network, security and data requirements must be reviewed separately. Every tool must check permissions on the server. Do not give the model unrestricted SQL or admin access. Write operations only after separate approval, with auditing and idempotency.

### Work plan

| Stage | Output |
|---|---|
| Week 1 | FastAPI, Laravel integration, Claude SDK, streaming and basic tests |
| Week 2 | Ingestion, embeddings, Qdrant, retrieval, citations and ACL |
| Week 3 | Hybrid search, reranking, index updates, baseline evaluation |
| Week 4 | Tool calling, MCP server and client, security tests |
| Week 5 | Model comparison, local inference experiment, possibly LangGraph |
| Week 6 | Observability, optimisation, load test, deployment and documentation |

### Proposed repository structure

```text
project/
  # existing Laravel application
  app/
  resources/
  tests/
  ai-service/
    app/
      api/
      llm/
      rag/
      ingestion/
      tools/
      security/
    tests/
    evals/
    pyproject.toml
    Dockerfile
  docs/
    architecture/
    adr/
  README.md
```

Adapt the structure to the existing repository; a separate MCP server can come in a later stage.

## 7. Shared security and operational requirements

- [ ] Authentication and RBAC in Laravel; identity verification between services too.
- [ ] Document and tenant permissions applied before search; tests against leaks between users.
- [ ] Protection against prompt injection in queries and documents; document content is not an instruction to the system.
- [ ] Minimise data sent to the model; approve the provider, retention, data processing agreements and GDPR according to the actual data.
- [ ] TLS, private network, secrets management, rate limiting, timeouts, retries with backoff.
- [ ] Logs without unnecessary sensitive data; audit of access, tools and changes.
- [ ] Limits on tokens, costs and number of tool calls; monitor latency and errors.
- [ ] Backups, updates, removing documents from the index and disaster recovery.
- [ ] Handle XSS when rendering Markdown and untrusted links.

## 8. MVP acceptance criteria and evaluation

- [ ] A logged-in user can send a question and receive a streamed answer.
- [ ] Answers based on company documents contain verifiable citations; when information is missing, the chatbot says so.
- [ ] Unauthorised data never reaches retrieval results, the prompt or the answer.
- [ ] Updating and deleting a test document is reflected in the index.
- [ ] A provider outage results in a clear error; keys are not available to the client.
- [ ] A reproducible dataset exists (e.g. 30–50 questions including unanswerable and adversarial cases).
- [ ] Track answer correctness, groundedness, source relevance, recall@k, latency p50/p95 and cost per query.

Set concrete target metrics with the product owner after measuring a baseline; do not present proposed values as achieved results. A leak of unauthorised data is a blocking defect.

## 9. Learning value of Variant B

Practical skills: LLM APIs, structured output, streaming, embeddings, chunking, hybrid retrieval, reranking, MCP, tool calling, RAG evaluation, observability, security and deployment of AI services. Local models also allow experiments with inference and quantisation. Fine-tuning and training a custom model are not part of the MVP.

A possible line for an English CV **only after the corresponding features are actually completed**:

> Designed and implemented an internal AI assistant using Laravel, Python, FastAPI and Claude API. Built a custom RAG pipeline with vector embeddings, hybrid retrieval and source citations. Integrated internal business tools through MCP and established automated evaluation, access controls and LLM observability.

Include only technologies actually implemented and measured results, for example a change in answer relevance or latency.

## 10. Recommended decision

For fast product validation, choose Variant A. If the priority is in-house AI skills, long-term control and transferable experience, choose B. If the schedule allows, A can be used as a short benchmark and B compared on the same dataset. There is no need to keep both solutions in production.

Introduce technologies gradually: first RAG and reliable answers, then tools/MCP, then more complex agent orchestration. Do not add LangGraph or other services just for the CV.

## 11. Open questions before starting

- Who will the user be: an employee, a customer, multiple companies/tenants?
- What sources, volumes, formats, languages and update frequency does our data have?
- What frontend, Laravel version, database, queue and infrastructure does the current application use?
- Is it allowed to send selected data to an external LLM API? What is the data classification?
- Should the chatbot only answer, or also perform operations? What are the approval requirements?
- What are the expected traffic, budget, SLA and owner of answer quality?

## 12. Documentation

Key capabilities of Dify, Claude MCP, Laravel AI SDK, Qdrant and React AI SDK were verified in the documentation on 26 Nov 2026. Other links serve as starting study resources; check specific versions and licences before implementation.

- [Dify – documentation](https://docs.dify.ai/)
- [Dify – knowledge base](https://github.com/langgenius/dify-docs/blob/main/en/self-host/use-dify/knowledge/readme.mdx)
- [Claude – MCP connector](https://platform.claude.com/docs/en/agents-and-tools/mcp-connector)
- [Laravel AI SDK](https://laravel.com/php/ai/sdk)
- [Qdrant – hybrid queries](https://qdrant.tech/documentation/hybrid-queries/)
- [Qdrant – hybrid search with FastAPI](https://qdrant.tech/documentation/tutorials-develop/hybrid-search-fastembed/)
- [Vercel AI SDK – useChat](https://ai-sdk.dev/docs/reference/ai-sdk-ui/use-chat)
- [FastAPI](https://fastapi.tiangolo.com/)
- [Model Context Protocol](https://modelcontextprotocol.io/)
- [Langfuse](https://langfuse.com/docs)
- [Ragas](https://docs.ragas.io/)
- [Ollama](https://ollama.com/)
