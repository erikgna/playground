# AI Engineer Learning Plan

Trimmed from [roadmap.sh/ai-engineer](https://roadmap.sh/ai-engineer) on 2026-11-02 to only what matters. Most of the full roadmap is a list of vendors. This list covers the concepts underneath them.

The method is one project built in stages, where each stage teaches the next concept. Learn from raw provider SDKs first and leave frameworks for later.

---

## 1. How LLMs Behave
- [ ] Tokens: what they are and how they drive cost and limits
- [ ] Context window: size limits, and why quality drops on long inputs
- [ ] Sampling: temperature and top-p, and why outputs vary between runs

**Build:** a CLI chat app with streaming, using one provider SDK.

## 2. Prompting & Structured Output
- [ ] System prompts: role, behavior, constraints
- [ ] Few-shot examples
- [ ] Chain of thought / letting the model reason before answering
- [ ] Structured output: getting reliable JSON back

**Build:** add a command that extracts structured data (JSON) from text.

## 3. Tool / Function Calling
- [ ] Defining tools (name, description, schema)
- [ ] Handling tool calls and returning results to the model

**Build:** give the chat app one or two tools (e.g. read a file, search the web).

## 4. Embeddings & RAG
- [ ] What embeddings are and how similarity search works
- [ ] Chunking strategies
- [ ] Indexing and retrieval with one vector store (pgvector or Chroma)
- [ ] Generation grounded in the retrieved context
- [ ] RAG vs fine-tuning: when each one fits (usually RAG)

**Build:** "chat with my notes" over a folder of Markdown files, with no framework.

## 5. Context Engineering
- [ ] Choosing what goes into the context window, and when
- [ ] Memory: short-term (conversation) vs long-term (stored and retrieved)
- [ ] Compaction and summarization of long histories
- [ ] Context failure modes: too much context, conflicting context, stale context

**Build:** add memory and history compaction to the chat app.

## 6. Agents
- [ ] The agent loop: model → tool call → result → repeat until done
- [ ] Stopping conditions, error handling, and step limits
- [ ] Single agent with good tools vs multi-agent (start with one agent)

**Build:** write your own agent loop. Only after that, look at one agent SDK (e.g. Claude Agent SDK) and compare it with your loop.

## 7. MCP (Model Context Protocol)
- [ ] Host / client / server roles
- [ ] Tools, resources, and prompts
- [ ] Local (stdio) vs remote (HTTP) transport

**Build:** expose your app's tools as an MCP server and connect it to Claude Code.

## 8. Evals & Safety
- [ ] A test set of real inputs with expected outcomes
- [ ] Deterministic checks (format, contains, exact match)
- [ ] LLM-as-judge for open-ended answers
- [ ] Run the evals on every prompt or model change (regression testing)
- [ ] Tracing: log every prompt, tool call, token count, and latency
- [ ] Prompt injection: what it is and how to limit the damage (least-privilege tools, validating outputs)

**Build:** an eval suite and tracing for the RAG/agent app.

## 9. Production: Cost, Latency & Reliability
- [ ] Where cost and latency come from (input vs output tokens, measuring with traces)
- [ ] Prompt caching: stable prefix first, verifying cache hits, silent invalidators
- [ ] Choosing the model per task (cheap model to classify/route, strong model to reason)
- [ ] Token budgets per request, per task, and per user
- [ ] Retries with backoff for transient errors (429/529/5xx), fallback model
- [ ] Batch API for work nobody is waiting on

**Build:** add caching, model routing, a per-user budget and a fallback model to the app; compare cost and latency before and after.

## 10. Retrieval Quality
- [ ] Evaluating retrieval separately from generation (recall@k, MRR)
- [ ] Keyword search (BM25) and why vectors miss exact terms
- [ ] Hybrid search with Reciprocal Rank Fusion
- [ ] Query rewriting
- [ ] Reranking

**Build:** a retrieval eval for "chat with my notes", and measure what each technique adds.

## 11. Shipping the Feature
- [ ] Streaming to a web UI with Server-Sent Events (reconnection, replay)
- [ ] Human-in-the-loop: approving dangerous tool calls before they run
- [ ] Durable execution: saving state per step, resuming after a crash, idempotency
- [ ] Cancelling a run mid-stream

**Build:** put the agent behind an HTTP server with a web page: streaming, approval for destructive tools, cancel, and resume after a restart.

---

## Later, Only When a Project Needs It
- An observability tool (e.g. Langfuse)
- Local models via Ollama
- Multimodal: vision input, speech-to-text
- Fine-tuning
- Frameworks (LangChain, LlamaIndex), once you know what they hide
