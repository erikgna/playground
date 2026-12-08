# AI Engineer Learning Plan

Based on [roadmap.sh/ai-engineer](https://roadmap.sh/ai-engineer). Lessons 1–16 cover the core concepts and production practice. Lessons 17–26 cover the rest of that roadmap (checked against the site on 2026-11-26), so you don't need the site to follow it.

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
- [ ] Fallback model (how the SDK already retries 429/529/5xx with backoff is in [AI Agents lesson 1](../ai-agents/01-react.md))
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
- [ ] Cancelling a run mid-stream

Human-in-the-loop approval and durable execution (checkpoints, resuming after a crash, idempotency) are in [AI Agents lesson 7](../ai-agents/07-harness.md).

**Build:** put the agent behind an HTTP server with a web page: streaming and cancel. Reuse the lesson 7 graph for approval and resume.

## 12. Workflow Patterns
- [ ] Workflow vs agent: who decides the next step, and why most features are workflows
- [ ] Prompt chaining with gates (code checks between steps)
- [ ] Routing: a classifier picks the prompt, context or model
- [ ] Parallelization: sectioning (independent parts, guardrails) and voting (ambiguous decisions)
- [ ] Orchestrator-workers: the model plans the split, workers run with isolated context
- [ ] Evaluator-optimizer: generate, grade against a rubric, fix (with a round limit)

**Build:** rewrite the support feature as a workflow and compare it with the agent version on the same eval set (accuracy, calls, cost, latency).

## 13. Reasoning Models & Thinking
- [ ] Native thinking vs "think step by step" in the prompt
- [ ] Controls: effort, adaptive vs disabled, summarized vs omitted display (and why `budget_tokens` is gone)
- [ ] Thinking tokens are output tokens: cost, and latency to the first visible text
- [ ] When thinking helps and when it only spends (measure per task)
- [ ] Interleaved thinking with tools: keep thinking blocks in history unchanged
- [ ] Effort as a versioned parameter in evals and tracing

**Build:** run the same problem set at different effort levels and with thinking on/off; compare accuracy, thinking tokens, cost and latency.

## 14. Agent Security & Guardrails
- [ ] The lethal trifecta: untrusted content + private data + a way out
- [ ] Why the prompt (spotlighting, instructions) reduces attacks but can't guarantee anything
- [ ] Code-level defenses: session bound to the user (the model doesn't pick identity or recipient), data minimization, egress allowlist, output validation
- [ ] Measuring attacks by what the agent did (tool log), while keeping the legitimate case working
- [ ] PII: masking vs reversible redaction, validating CPF/card to avoid false positives
- [ ] Sandboxing model-written code: no secrets, no network, time and memory limits

**Build:** attack your own support agent with malicious tickets at three defense levels (naive, prompt, code) and count leaks; add PII redaction and a sandbox for generated code.

## 15. Documents & Multimodal
- [ ] Sending the PDF directly vs extracted text: layout, scanned pages, tokens
- [ ] Hybrid strategy: text when there is a text layer, PDF when there isn't
- [ ] Structured extraction scored per field, with normalization and internal consistency checks
- [ ] Images: cost per pixel, choosing the smallest resolution that still passes the eval
- [ ] Citations with page locations
- [ ] At scale: Batch API, cheaper model if the eval allows, human review queue

**Build:** generate invoices with known answers (including a scanned one) and measure per-field accuracy, tokens and cost for PDF vs text vs hybrid, image resolutions, and batch extraction.

## 16. The Production Feedback Loop
- [ ] Releases: prompt + model + effort versioned together, with the release name in every trace
- [ ] Production signals: thumbs up/down, edits, behavior, cost and latency per release
- [ ] Online evals: an LLM judge on a sample of real traffic, compared against user feedback
- [ ] Curation: bad traces become eval cases after a human writes what "correct" means
- [ ] Shadow runs with a pairwise judge (both orders, to cancel position bias); A/B tests when needed
- [ ] Activation gated on no regressions; instant rollback; model migration as just another release

**Build:** run simulated traffic on a release, judge a sample, turn the failures into eval cases, and ship the fixed release through eval, shadow and the gate.

## 17. AI Engineering & the Model Landscape
- [ ] What an AI Engineer is: roles and responsibilities, impact on product development
- [ ] AI Engineer vs ML Engineer, AI vs AGI
- [ ] Training vs inference, pre-trained models, what fine-tuning changes
- [ ] Closed vs open-source vs self-hosted models
- [ ] Closed models: Anthropic Claude, OpenAI (GPT, o-series), Google Gemini, Cohere, Mistral
- [ ] Open models: Meta Llama, DeepSeek, Qwen, Gemma
- [ ] Choosing the right model for a task (quality, cost, latency, context size, data rules)

**Build:** run the same eval set from lesson 8 against two closed models and one open model, and compare accuracy, cost and latency.

## 18. Platforms, APIs & Local Models
- [ ] Provider APIs: Claude Messages API, OpenAI Responses API, Google Gemini API
- [ ] OpenAI-compatible APIs, and why so many providers copy that shape
- [ ] OpenRouter: one API in front of many providers
- [ ] Local models: Ollama and LM Studio
- [ ] Hugging Face: Hub, Tasks, Inference SDK, Transformers.js

**Build:** put the chat app behind a small provider interface and run it against Claude, an OpenRouter model, and a local Ollama model.

## 19. Prompting & Sampling Gaps
- [ ] Prompt anatomy: input format (how you lay out the input the model reads)
- [ ] Zero-shot vs few-shot
- [ ] Top-K and repetition penalties (the sampling parameters lesson 1 skipped)
- [ ] Prompt caching: stable prefix first, checking cache hits
- [ ] Inference engineering: what the term means (ReAct prompting and harness engineering are in [AI Agents lessons 1 and 7](../ai-agents/ai-agents-roadmap.md))

**Build:** add prompt caching to the chat app's system prompt and tools, and measure cached vs uncached cost and latency.

## 20. Embeddings & Vector Databases in Depth
- [ ] RAG use cases: where retrieval fits and where it doesn't
- [ ] Embedding use cases beyond RAG: semantic search, classification, recommendations, anomaly detection
- [ ] Embedding models: OpenAI, Gemini, Cohere, Jina, Sentence Transformers, models on Hugging Face
- [ ] Vector databases (pick one more): Chroma, Pinecone, Weaviate, FAISS, LanceDB, Qdrant, Supabase, MongoDB Atlas
- [ ] Indexing embeddings and performing similarity search at scale
- [ ] RAG with dynamic (metadata) filters
- [ ] RAG frameworks: LangChain, LlamaIndex, Haystack, RAGFlow, compared with your no-framework version

**Build:** add metadata filters (folder, date) to "chat with my notes", then rebuild it once with LlamaIndex or LangChain and compare it with your version.

## 21. Context Engineering in Depth
- [ ] Context vs prompt engineering, and what a context layer is
- [ ] Context sources and state & historical context
- [ ] Long-context processing
- [ ] Context evaluation and context security
- [ ] Tools & context warehouses: modus, DataHub, Atlan, PostHog (know what they are)

Context isolation and multi-agent context sharing are in [AI Agents lesson 6](../ai-agents/06-multi-agent.md).

**Build:** measure the app's answer quality as you add sources to its context, and find the point where more context makes it worse.

## 22. Agents & MCP in Depth
- [ ] Agent use cases: where an agent pays off over a fixed workflow
- [ ] Agent SDKs: OpenAI AgentKit & Agents SDK, Google ADK, Vertex AI Agent Builder (the framework map and Claude Agent SDK are in [AI Agents lesson 7](../ai-agents/07-harness.md))

ReAct is in [AI Agents lesson 1](../ai-agents/01-react.md) and multi-agent systems in [lesson 6](../ai-agents/06-multi-agent.md).
- [ ] MCP data layer vs transport layer
- [ ] Building an MCP client (lesson 7 built only a server), connecting to local and remote servers

**Build:** rebuild your lesson 6 agent with the Claude Agent SDK and one other SDK, then compare both with your hand-written loop. Write a small MCP client that connects to your lesson 7 server.

## 23. AI Safety & Ethics
- [ ] Security and privacy concerns (what the model sees, logs, data retention)
- [ ] Adding end-user IDs to requests
- [ ] Knowing your customers and use cases
- [ ] Constraining inputs and outputs

Bias testing, output moderation and red teaming (adversarial testing) are in [AI Agents lesson 10](../ai-agents/10-guardrails.md).

**Build:** add end-user IDs to the app's requests and constrain its inputs and outputs.

## 24. Evaluation & Observability Tools
- [ ] Observability tools: Arize AI
- [ ] Evaluation tools: run DeepEval or RAGAS for real

Tracing, structured logs, OpenTelemetry and the tool map (Langfuse, LangSmith, Helicone, OpenLLMetry) are in [AI Agents lesson 9](../ai-agents/09-observability.md). Evaluation types, metrics (pass@k, pass^k, latency) and judge vs human review are in [AI Agents lesson 8](../ai-agents/08-testing.md).

**Build:** send your traces to Langfuse over OTLP (AI Agents lesson 9), and rerun the RAG evals with RAGAS or DeepEval to compare them with your own.

## 25. Multimodal AI
- [ ] Use cases: image understanding, image generation, video understanding, audio processing
- [ ] Speech-to-text and text-to-speech
- [ ] APIs: OpenAI Vision, DALL-E, NanoBanana (Gemini image), Whisper, Hugging Face models
- [ ] Multimodal apps with LangChain and LlamaIndex

**Build:** add image input and voice (speech-to-text in, text-to-speech out) to the chat app.

## 26. Development Tools
- [ ] AI-assisted coding tools: Claude Code, Codex, Gemini, Cursor, OpenCode, Replit
- [ ] Vibe coding: what it is and where it breaks

**Build:** this lesson is roadmap 3 (Claude Code & Vibe Coding).

---

## Later, Only When a Project Needs It
- Fine-tuning a model yourself (lesson 4 covers when to choose it over RAG)

---

## After This Roadmap

Other roadmap.sh roadmaps, in the order to follow them. Each file has the full topic list, so you don't need to go back to the site:

1. [AI Agents](../roadmap-1-ai-agents.md)
2. [Prompt & Context Engineering](../roadmap-2-prompt-context-engineering.md)
3. [Claude Code & Vibe Coding](../roadmap-3-claude-code-vibe-coding.md)
4. [AI Red Teaming](../roadmap-4-ai-red-teaming.md), if security interests you
5. [Inference Engineering & Forward Deployed Engineer](../roadmap-5-inference-fde.md), only if you want to serve models yourself or work embedded with clients
6. [Machine Learning, MLOps & AI and Data Scientist](../roadmap-6-ml-mlops-data-science.md), only if you want to train models (a different career track)
