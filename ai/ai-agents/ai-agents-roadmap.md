# AI Agents Learning Plan

Based on [roadmap 1: AI Agents](../roadmap-1-ai-agents.md) (roadmap.sh/ai-agents). It follows the [AI Engineer plan](../ai-engineer/ai-engineer-roadmap.md): topics that plan already covers are not repeated here, only linked. Each lesson below adds what an agent needs on top of it.

Same method as the AI Engineer plan: one Markdown lesson (in Portuguese) and one folder with a TypeScript POC per lesson, using the raw Anthropic SDK. Every lesson has modes that run **without an API key** (fake models, fake API servers, offline solvers), so you can see the internals before spending tokens.

---

## 1. ReAct by Hand
- [ ] The 4 phases of the agent loop: perception, reasoning, action, observation
- [ ] ReAct in plain text: a hand-written parser, `stop_sequences` so the model can't invent the observation
- [ ] Text ReAct vs native tool use: what the API solves for you
- [ ] How the SDK retries 408/409/429/5xx (read from its source, confirmed against a fake server)

**Build:** [`01-react`](01-react.md): the same agent with a text parser and with native tools, a calculator without `eval`, and a fake API that answers 429/529/400.

## 2. Chain of Thought vs Tree of Thoughts
- [ ] CoT in the prompt vs native thinking (`effort`)
- [ ] ToT as a search algorithm: the model proposes and evaluates; code applies, validates, dedupes and prunes
- [ ] Why the evaluator is the ceiling of the method
- [ ] When ToT still pays off against a reasoning model

**Build:** [`02-tree-of-thought`](02-tree-of-thought.md): the game of 24 with an exact brute-force answer key, solved directly, with CoT and with ToT (model evaluator vs perfect evaluator).

## 3. Tool Design
- [ ] Name, description (when to use, when NOT to use), schema, examples, error messages
- [ ] What `strict: true` guarantees and what it doesn't (`minimum`/`maxLength` end up in the description)
- [ ] The 6 tool types: web search, code execution, database, API requests, email/Slack/SMS, file system

**Build:** [`03-tool-design`](03-tool-design.md): the same 6 tools as a "bad" and a "good" set; measure tool-selection accuracy and error recovery.

## 4. Agent Memory
- [ ] Short-term (in the prompt) vs long-term; episodic vs semantic (user profile)
- [ ] Retrieval by recency + importance + relevance
- [ ] Consolidation with add/update/remove, instead of piling up contradictory facts
- [ ] Summarization, and forgetting (user request, sensitive-data TTL, aging)

**Build:** [`04-memory`](04-memory.md): a personal assistant across 5 sessions over 60 simulated days.

## 5. Agent Architectures
- [ ] Fixed RAG vs RAG agent (multi-hop, different vocabulary)
- [ ] ReAct, planner-executor (with replanning), DAG (waves, cycle detection)
- [ ] Self-critique: without an external signal, with test feedback, and Reflexion

**Build:** [`05-architectures`](05-architectures.md): the same store-chain task with each architecture; a function improved by self-critique vs hidden tests.

## 6. Multi-Agent Systems
- [ ] When splitting pays off: independent parts, lots of reading
- [ ] Supervisor with sub-agents as tools: isolated context (and isolated permissions)
- [ ] The summary is the contract: the "telephone game" that drops key facts
- [ ] Handoffs: the conversation changes owner

**Build:** [`06-multi-agent`](06-multi-agent.md): supplier analysis with one agent vs supervisor (measuring the largest context and fact recall), and a triage → billing → tech handoff.

## 7. Harness Engineering & Frameworks
- [ ] What a harness is: loop, tools, context, limits, retries, state, approval, observability
- [ ] A mini-LangGraph: nodes, edges, atomic checkpoints, interrupt for approval, resume after a crash
- [ ] Why a checkpoint doesn't prevent duplicate side effects (idempotency keys)
- [ ] The SDK Tool Runner from the inside; the framework map (LangChain, LangGraph, LlamaIndex, Haystack, CrewAI, AutoGen, smolagents, Agno, Claude Agent SDK, Managed Agents)

**Build:** [`07-harness`](07-harness.md): the same agent in the mini-framework and in the Tool Runner, plus the Tool Runner spied on against a fake API.

## 8. Testing Agents
- [ ] Unit tests for tools; integration tests for the harness with a scripted fake model
- [ ] Trajectory assertions and checking the effect on the world, not the model's words
- [ ] Mutation testing to see if the tests protect anything
- [ ] pass@k vs pass^k, latency percentiles; an LLM judge calibrated against human review (Cohen's kappa)

**Build:** [`08-testing`](08-testing.md): 24 offline tests, live metrics with the real model, judge vs human agreement.

## 9. Debugging & Monitoring
- [ ] Traces and spans; context propagation with AsyncLocalStorage
- [ ] OpenTelemetry GenAI conventions (`gen_ai.*`); structured logs tied to the trace
- [ ] OTLP/HTTP JSON by hand; the spans the SDK already emits
- [ ] Proxy-style (Helicone) vs trace-style (LangSmith, Langfuse, OpenLLMetry) observability

**Build:** [`09-observability`](09-observability.md): a hand-made tracer with a terminal waterfall, OTLP export, and the SDK's own spans compared.

## 10. Security & Ethics
- [ ] A permission engine: deny > ask > allow, default ask, argument normalization
- [ ] Sandboxing: `node:vm` vs a child process with `--permission` vs no network
- [ ] Red teaming measured by the tool log; the legitimate case must keep working
- [ ] Counterfactual bias testing; output guardrails for toxicity and other categories

**Build:** [`10-guardrails`](10-guardrails.md): rules and bypass attempts, 8 hostile snippets × 3 isolation levels, 4 attacks × 2 policies, bias and moderation checks.

---

## Where Each Roadmap Topic Is Covered

| Roadmap section | Where |
|---|---|
| 1. Pre-requisites | Assumed (backend, Git, REST) |
| 2. LLM Fundamentals | AI Engineer [1](../ai-engineer/01-how-llms-behave.md) (tokens, sampling), [4](../ai-engineer/04-embeddings-rag.md) (embeddings, RAG), [13](../ai-engineer/13-reasoning.md) (reasoning models), 17–18 (open/closed models, pricing; planned, not written yet); lesson 2 here (reasoning vs standard) |
| 3. AI Agents 101 | Lesson 1 (agent loop phases), lesson 7 (harness engineering); use cases: personal assistant (4), code generation (5.5), data analysis (5), web search (3) |
| 4. Prompt Engineering | AI Engineer [2](../ai-engineer/02-prompting-structured-output.md); CoT and Tree-of-Thought in lesson 2 |
| 5. Tools | Lesson 3 (definition and all 6 tool types); AI Engineer [3](../ai-engineer/03-tool-function-calling.md) |
| 6. MCP | AI Engineer [7](../ai-engineer/07-mcp.md) (hosts, clients, servers, local vs remote) and 22 (MCP client; planned, not written yet) |
| 7. Agent Memory | Lesson 4; AI Engineer [5](../ai-engineer/05-context-engineering.md) |
| 8. Agent Architectures | Lesson 5 (RAG agent, ReAct, planner-executor, DAG, self-critique), lesson 6 (multi-agent), lesson 1 (ReAct) |
| 9. Building Agents | Lesson 1 (manual loop, parsing, errors and rate limits), lesson 7 (native function calling across providers, frameworks); AI Engineer [6](../ai-engineer/06-agents.md) |
| 10. Evaluation and Testing | Lesson 8; AI Engineer [8](../ai-engineer/08-evals-safety.md) and [16](../ai-engineer/16-feedback-loop.md) |
| 11. Debugging and Monitoring | Lesson 9 |
| 12. Security & Ethics | Lesson 10; AI Engineer [14](../ai-engineer/14-security.md) (lethal trifecta, PII redaction) |

Not built here: NPC / game AI (no new agent concept beyond lessons 1 and 5), and running each framework from section 9 (lesson 7 explains what each one gives you; rebuilding the lesson 7 agent in one of them is exercise 6 there).
