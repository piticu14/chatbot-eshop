# Firemní AI chatbot – návrh architektury a implementace

**Stav:** návrh k rozhodnutí · **Datum:** 26. 11. 2026

## 1. Cíl projektu

Vybudovat AI asistenta nad vlastními firemními daty a integrovat jej do existující Laravel administrace. Chatbot má poskytovat relevantní, ověřitelné odpovědi, respektovat oprávnění uživatelů a podle potřeby získávat aktuální informace z interních systémů.

Dokument porovnává dvě varianty: rychlé MVP a vlastní řešení zaměřené na rozvoj kompetencí v Applied AI Engineering. Předpokládáme interního asistenta s přihlášenými uživateli; tento předpoklad je nutné potvrdit.

## 2. Základní koncepty

- **LLM:** jazykový model generující odpovědi (Claude, GPT nebo lokální model).
- **RAG (Retrieval-Augmented Generation):** vyhledání relevantních podkladů a jejich předání modelu při odpovídání. Nejde o trénování modelu.
- **Embeddings:** vektorová reprezentace textu pro sémantické vyhledávání.
- **MCP (Model Context Protocol):** standardizované rozhraní pro přístup AI k nástrojům a zdrojům. Nenahrazuje RAG ani autorizaci.
- **Tool calling:** řízené volání funkcí, například získání stavu objednávky z Laravel API.

Dokumenty a znalostní báze jsou vhodné pro RAG; aktuální strukturovaná data (objednávky, faktury, zákazníci) pro autorizované API nástroje. Oba přístupy lze kombinovat.

## 3. Porovnání variant

| Kritérium | A – rychlé MVP | B – vlastní AI řešení |
|---|---|---|
| AI vrstva | Dify | Python + FastAPI |
| LLM | Claude API | Claude API, později další modely |
| RAG | Konfigurace v Dify | Vlastní pipeline + Qdrant |
| MCP | Volitelné | Vlastní server a klient, pokud přináší hodnotu |
| Frontend | Existující UI / React + TypeScript | Existující UI / React + TypeScript |
| Backend | Existující Laravel | Existující Laravel |
| Funkční MVP | 1–3 pracovní dny | 2–4 týdny |
| Rozšířená verze | Dle integrací | Přibližně 4–6 týdnů |
| Vzdělávací přínos | Integrace a konfigurace AI | Návrh, vývoj, evaluace a provoz AI systémů |
| Provozní složitost | Nižší vývojová, stále vlastní provoz při self-hostingu | Vyšší |

Odhady představují orientační rozsah pro jednoho backendového vývojáře, při dostupnosti dat a infrastruktury. Nejsou závazným odhadem produkčního nasazení ani výsledkem měření.

## 4. Frontend – doporučení společné pro obě varianty

**Preferovaná technologie pro nové samostatné rozhraní: React + TypeScript + Vite.** Tailwind CSS a shadcn/ui lze využít pro komponenty, pokud odpovídají existujícímu designu. React má vhodné nástroje pro streaming chatů, například Vercel AI SDK UI (`useChat`). Vue také podporuje streaming a AI SDK; React není podmínkou kvalitního AI řešení.

Pokud současná Laravel administrace používá Vue, Livewire nebo jinou zavedenou technologii, preferovat její zachování. Nezavádět druhý frontendový framework pouze kvůli chatbotu. Skutečný frontend administrace zatím není znám.

Frontend má podporovat historii, průběžné zobrazování odpovědi, citace zdrojů, zrušení generování, chybové stavy a zpětnou vazbu. Klíče poskytovatelů LLM nikdy nepatří do prohlížeče. Vercel AI SDK UI je volitelné: Laravel/FastAPI musí implementovat kompatibilní streamovací protokol, jinak použít vlastní SSE klient.

## 5. Varianta A – Dify + Claude API

### Architektura

```mermaid
flowchart TD
    UI[Chat UI] --> L[Laravel: auth, RBAC, API]
    L --> D[Dify: Chatflow a RAG]
    D --> C[Claude API]
    D --> K[Knowledge base]
    D -. volitelně .-> T[Autorizované firemní API]
```

### Stack

| Komponenta | Technologie |
|---|---|
| Aplikační backend | Existující Laravel |
| AI platforma | Dify, self-hosted Docker Compose nebo schválený cloud |
| LLM | Claude API |
| Embeddings a retrieval | Poskytovatel a úložiště podporované Dify |
| Frontend | Stávající UI, případně React + TypeScript |
| Monitoring | Laravel logy, Dify monitoring, metriky nákladů |

### Implementace

- [ ] Vybrat reprezentativní vzorek firemních dokumentů a testovacích otázek.
- [ ] Nasadit Dify a nastavit tajné klíče, síťové zabezpečení a zálohy.
- [ ] Nakonfigurovat Claude a embedding model, ověřit práci s češtinou a dalšími požadovanými jazyky.
- [ ] Vytvořit knowledge base, nastavit chunking a retrieval.
- [ ] Vytvořit Chatflow s instrukcemi, citacemi a odmítnutím odpovědi při nedostatku podkladů.
- [ ] Integrovat chatovací API Dify přes Laravel (server-to-server).
- [ ] Mapovat identitu uživatele a konverzace; kontrolovat oprávnění k datům před retrievalem.
- [ ] Přidat chat UI, streaming, testy a pilotní provoz.

### Výhody a omezení

Rychlé ověření užitečnosti, menší množství vlastního AI kódu a hotová správa znalostní báze. Nevýhodou je menší kontrola nad pipeline a závislost na platformě. Před komerčním použitím prověřit aktuální licenci Dify, zejména podmínky víceuživatelského SaaS a distribuce. Self-hosting Dify neznamená lokální inference: při použití Claude API se vybraný kontext odesílá poskytovateli.

## 6. Varianta B – vlastní AI řešení

### Architektura

```mermaid
flowchart TD
    UI[Chat UI] --> L[Laravel: auth, RBAC, business logic]
    L --> P[Python / FastAPI: AI orchestrace]
    P --> M[LLM provider adapter]
    M --> C[Claude API]
    M -. experiment .-> O[Ollama / lokální LLM]
    P --> R[RAG pipeline]
    R --> Q[Qdrant]
    P --> MC[MCP klient / tool calling]
    MC --> MS[MCP server]
    MS --> A[Autorizované Laravel API]
    S[Firemní dokumenty] --> I[Ingestion worker]
    I --> Q
    P --> F[Tracing a evaluace]
```

### Stack

| Komponenta | Technologie | Fáze |
|---|---|---|
| Backend | Laravel, stávající SQL databáze | MVP |
| AI service | Python + FastAPI + Pydantic | MVP |
| LLM | Anthropic Python SDK | MVP |
| RAG | Vlastní pipeline bez agentního frameworku | MVP |
| Vector DB | Qdrant | MVP |
| Embeddings | Sentence Transformers / FastEmbed nebo schválené API | MVP |
| Background jobs | Stávající Laravel queue / Redis dle potřeby | MVP |
| Hybrid retrieval | Dense + sparse search, RRF, reranking | Rozšíření |
| MCP | Oficiální MCP SDK, vlastní server a klient | Rozšíření |
| Orchestrace | LangGraph, jen pro složitější workflow | Rozšíření |
| Lokální inference | Ollama, vhodný Qwen nebo jiný model | Experiment |
| Observability | Langfuse nebo OpenTelemetry | Rozšíření |
| Evaluace | pytest, vlastní dataset, případně Ragas | Od začátku |
| Deployment | Docker, stávající infrastruktura / AWS | Dle prostředí |

Python volíme kvůli vzdělávacímu přínosu a přístupu k AI ekosystému, nikoliv z technické nutnosti. Laravel AI SDK podporuje agenty, embeddings a streaming; čistě PHP varianta je validní kompromis, pokud samostatná služba nepřináší dostatečnou hodnotu.

### RAG pipeline

1. Načtení a normalizace dokumentů, odstranění duplicit.
2. Chunking s metadaty: `document_id`, `source`, `version`, oprávnění a případný `tenant_id`.
3. Vytvoření embeddingů a idempotentní uložení do Qdrant.
4. Při dotazu ověřit identitu a oprávnění, vyhledat relevantní chunky s povinnými ACL filtry.
5. Volitelně kombinovat s lexikálním vyhledáváním a rerankingem.
6. Sestavit kontext s identifikátory zdrojů, zavolat LLM, streamovat odpověď a citace.
7. Ověřit citace, zaznamenat provozní metriky a aktualizovat index při změně či odstranění dokumentu.

### MCP a aktuální firemní data

Začít běžnými autorizovanými funkcemi, poté implementovat MCP jako interoperabilní rozhraní. Příklady read-only tools: `get_order_status`, `search_products`, `get_invoice_summary`. Názvy jsou pouze ilustrativní; skutečné nástroje závisí na doméně.

Python MCP klient může volat privátní MCP server bez jeho vystavení internetu. Claude API nabízí i přímý vzdálený MCP konektor; jeho síťové, bezpečnostní a datové požadavky je nutné samostatně prověřit. Každý nástroj musí kontrolovat oprávnění na serveru. Neposkytovat modelu neomezené SQL ani administrátorské přístupy. Zápisové operace až po samostatném schválení, s auditováním a idempotencí.

### Plán práce

| Etapa | Výstup |
|---|---|
| Týden 1 | FastAPI, integrace Laravelu, Claude SDK, streaming a základní testy |
| Týden 2 | Ingestion, embeddings, Qdrant, retrieval, citace a ACL |
| Týden 3 | Hybrid search, reranking, aktualizace indexu, evaluace baseline |
| Týden 4 | Tool calling, MCP server a klient, bezpečnostní testy |
| Týden 5 | Porovnání modelů, experiment s lokální inference, případně LangGraph |
| Týden 6 | Observability, optimalizace, load test, deployment a dokumentace |

### Navržená struktura repozitáře

```text
project/
  # existující Laravel aplikace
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

Strukturu přizpůsobit existujícímu repozitáři; samostatný MCP server může vzniknout až v další etapě.

## 7. Společné bezpečnostní a provozní požadavky

- [ ] Autentizace a RBAC v Laravelu; ověření identity také mezi službami.
- [ ] Dokumentová a tenantová oprávnění před vyhledáváním; testy proti úniku mezi uživateli.
- [ ] Ochrana před prompt injection v dotazech a dokumentech; obsah dokumentu není instrukce pro systém.
- [ ] Minimalizace dat odesílaných modelu; schválení poskytovatele, retention, zpracovatelské smlouvy a GDPR podle skutečných dat.
- [ ] TLS, privátní síť, secrets management, rate limiting, timeouty, retry s backoffem.
- [ ] Logy bez zbytečných citlivých údajů; audit přístupů, nástrojů a změn.
- [ ] Limity tokenů, nákladů a počtu volání nástrojů; sledování latence a chyb.
- [ ] Zálohy, aktualizace, odstraňování dokumentů z indexu a obnova po výpadku.
- [ ] Ošetřit XSS při zobrazování Markdownu a nedůvěryhodných odkazů.

## 8. Akceptační kritéria MVP a evaluace

- [ ] Přihlášený uživatel může odeslat dotaz a dostat streamovanou odpověď.
- [ ] Odpovědi založené na firemních dokumentech obsahují ověřitelné citace; při nedostatku informací chatbot tuto skutečnost sdělí.
- [ ] Nepovolená data se nedostanou do retrieval výsledků, promptu ani odpovědi.
- [ ] Aktualizace a odstranění testovacího dokumentu se promítnou do indexu.
- [ ] Výpadek poskytovatele vede ke srozumitelné chybě; klíče nejsou dostupné klientovi.
- [ ] Existuje reprodukovatelný dataset (např. 30–50 dotazů včetně nezodpověditelných a adversarial případů).
- [ ] Evidovat správnost odpovědí, groundedness, relevanci zdrojů, recall@k, latenci p50/p95 a náklady na dotaz.

Konkrétní cílové metriky stanovit s vlastníkem produktu po změření baseline; nevydávat navržené hodnoty za dosažené výsledky. Únik neoprávněných dat je blokující chyba.

## 9. Vzdělávací přínos varianty B

Praktické kompetence: LLM API, structured output, streaming, embeddings, chunking, hybrid retrieval, reranking, MCP, tool calling, RAG evaluation, observability, bezpečnost a nasazení AI služeb. Lokální modely navíc umožní experimentovat s inference a kvantizací. Fine-tuning ani trénování vlastního modelu nejsou součástí MVP.

Možná formulace do anglického CV **až po skutečném dokončení odpovídajících funkcí**:

> Designed and implemented an internal AI assistant using Laravel, Python, FastAPI and Claude API. Built a custom RAG pipeline with vector embeddings, hybrid retrieval and source citations. Integrated internal business tools through MCP and established automated evaluation, access controls and LLM observability.

Doplnit pouze skutečně implementované technologie a naměřené výsledky, například změnu relevance odpovědí nebo latence.

## 10. Doporučené rozhodnutí

Pro rychlé ověření produktu zvolit variantu A. Pokud je prioritou vlastní AI kompetence, dlouhodobá kontrola a přenositelnost zkušeností, zvolit B. Pokud to harmonogram dovolí, lze A použít jako krátký benchmark a na stejném datasetu porovnávat B. Není nutné udržovat obě řešení v produkci.

Zavádět technologie postupně: nejprve RAG a spolehlivé odpovědi, potom tools/MCP, následně složitější agentní orchestrace. Nepřidávat LangGraph ani další služby jen kvůli životopisu.

## 11. Otevřené otázky před zahájením

- Kdo bude uživatel: zaměstnanec, zákazník, více firem/tenantů?
- Jaké zdroje, objemy, formáty, jazyky a frekvence aktualizace dat máme?
- Jaký frontend, verzi Laravelu, databázi, queue a infrastrukturu používá současná aplikace?
- Je povoleno odesílat vybraná data do externího LLM API? Jaká je klasifikace dat?
- Má chatbot pouze odpovídat, nebo také provádět operace? Jaké jsou požadavky na schvalování?
- Jaký je očekávaný provoz, rozpočet, SLA a vlastník kvality odpovědí?

## 12. Dokumentace

Klíčové schopnosti Dify, Claude MCP, Laravel AI SDK, Qdrant a React AI SDK ověřeny v dokumentaci dne 26. 11. 2026. Ostatní odkazy slouží jako výchozí studijní zdroje; konkrétní verze a licence ověřit před implementací.

- [Dify – dokumentace](https://docs.dify.ai/)
- [Dify – knowledge base](https://github.com/langgenius/dify-docs/blob/main/en/self-host/use-dify/knowledge/readme.mdx)
- [Claude – MCP connector](https://platform.claude.com/docs/en/agents-and-tools/mcp-connector)
- [Laravel AI SDK](https://laravel.com/php/ai/sdk)
- [Qdrant – hybrid queries](https://qdrant.tech/documentation/hybrid-queries/)
- [Qdrant – hybrid search s FastAPI](https://qdrant.tech/documentation/tutorials-develop/hybrid-search-fastembed/)
- [Vercel AI SDK – useChat](https://ai-sdk.dev/docs/reference/ai-sdk-ui/use-chat)
- [FastAPI](https://fastapi.tiangolo.com/)
- [Model Context Protocol](https://modelcontextprotocol.io/)
- [Langfuse](https://langfuse.com/docs)
- [Ragas](https://docs.ragas.io/)
- [Ollama](https://ollama.com/)
