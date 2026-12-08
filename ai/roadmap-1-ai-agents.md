# Roadmap 1: AI Agents

Source: [roadmap.sh/ai-agents](https://roadmap.sh/ai-agents), copied on 2026-11-26 (roadmap last updated 2026-11-21).

Lessons and POCs for this roadmap: [ai-agents/](ai-agents/ai-agents-roadmap.md).

Topics are listed in the order the roadmap shows them. Names are as they appear there, with spelling typos fixed. Items marked *(L1–8)* overlap with a lesson you already did in the AI Engineer plan, so treat them as review.

---

## 1. Pre-requisites
- [ ] Basic Backend Development
- [ ] Git and Terminal Usage
- [ ] REST API Knowledge

## 2. LLM Fundamentals
- [ ] Transformer Models and LLMs
- [ ] Model Mechanics *(L1)*
  - [ ] Tokenization
  - [ ] Context Windows
  - [ ] Token Based Pricing
- [ ] Generation Controls *(L1)*
  - [ ] Temperature
  - [ ] Top-p
  - [ ] Frequency Penalty
  - [ ] Presence Penalty
  - [ ] Stopping Criteria
  - [ ] Max Length
- [ ] Open Weight Models
- [ ] Closed Weight Models
- [ ] Pricing of Common Models
- [ ] Streamed & Unstreamed Responses
- [ ] Reasoning vs Standard Models
- [ ] Fine-tuning vs Prompt Engineering
- [ ] Embeddings and Vector Search *(L4)*
- [ ] Understand the Basics of RAG *(L4)*

## 3. AI Agents 101
- [ ] What are AI Agents?
- [ ] What are Tools?
- [ ] Agent Loop *(L6)*
  - [ ] Perception / User Input
  - [ ] Reason and Plan
  - [ ] Acting / Tool Invocation
  - [ ] Observation & Reflection
- [ ] What is Harness Engineering?
- [ ] Example Use Cases
  - [ ] Personal assistant
  - [ ] Code generation
  - [ ] Data analysis
  - [ ] Web Scraping / Crawling
  - [ ] NPC / Game AI

## 4. Prompt Engineering
- [ ] What is Prompt Engineering *(L2)*
- [ ] Writing Good Prompts
  - [ ] Be specific in what you want
  - [ ] Provide additional context
  - [ ] Use relevant technical terms
  - [ ] Use examples in your prompt
  - [ ] Iterate and test your prompts
  - [ ] Specify length, format, etc.
- [ ] Chain of Thought (CoT) *(L2)*
- [ ] Tree-of-Thought

## 5. Tools
- [ ] Tool Definition *(L3)*
  - [ ] Name and Description
  - [ ] Input / Output Schema
  - [ ] Error Handling
  - [ ] Usage Examples
- [ ] Examples of Tools
  - [ ] Web Search
  - [ ] Code Execution / REPL
  - [ ] Database Queries
  - [ ] API Requests
  - [ ] Email / Slack / SMS
  - [ ] File System Access

## 6. Model Context Protocol (MCP) *(L7)*
- [ ] Core Components
  - [ ] MCP Hosts
  - [ ] MCP Client
  - [ ] MCP Servers
- [ ] Creating MCP Servers
- [ ] Deployment Modes
  - [ ] Local Desktop
  - [ ] Remote / Cloud

## 7. Agent Memory
- [ ] What is Agent Memory? *(L5)*
- [ ] Short Term Memory (within the prompt)
- [ ] Long Term Memory (vector DB / SQL / custom)
- [ ] Episodic vs Semantic Memory
- [ ] Maintaining Memory
  - [ ] RAG and Vector Databases
  - [ ] User Profile Storage
  - [ ] Summarization / Compression
  - [ ] Forgetting / Aging Strategies

## 8. Agent Architectures
- [ ] RAG Agent
- [ ] ReAct (Reason + Act)
- [ ] Planner Executor
- [ ] DAG Agents
- [ ] Multi-Agents
- [ ] Self-critique Agents

## 9. Building Agents
- [ ] Manual (from scratch) *(L6)*
  - [ ] Direct LLM API calls
  - [ ] Implementing the agent loop
  - [ ] Parsing model output
  - [ ] Error & rate-limit handling
- [ ] LLM Native "Function Calling" *(L3)*
  - [ ] OpenAI Function Calling
  - [ ] OpenAI Assistant API
  - [ ] Gemini Function Calling
  - [ ] Anthropic Tool Use
- [ ] Building Using Frameworks
  - [ ] LangChain
  - [ ] LangGraph
  - [ ] Haystack
  - [ ] LlamaIndex
  - [ ] CrewAI
  - [ ] AutoGen
  - [ ] Smol Depot (smolagents)
  - [ ] Agno

## 10. Evaluation and Testing *(L8)*
- [ ] Metrics to Track
- [ ] Unit Testing for Individual Tools
- [ ] Integration Testing for Flows
- [ ] Human in the Loop Evaluation
- [ ] Frameworks
  - [ ] LangSmith
  - [ ] DeepEval
  - [ ] Ragas

## 11. Debugging and Monitoring
- [ ] Structured logging & tracing *(L8)*
- [ ] Observability Tools
  - [ ] LangSmith
  - [ ] Helicone
  - [ ] LangFuse
  - [ ] openllmetry

## 12. Security & Ethics
- [ ] Prompt Injection / Jailbreaks *(L8)*
- [ ] Tool sandboxing / Permissioning
- [ ] Data Privacy + PII Redaction
- [ ] Bias & Toxicity Guardrails
- [ ] Safety + Red Team Testing
