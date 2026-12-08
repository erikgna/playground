# Roadmap 2: Prompt & Context Engineering

Source: [roadmap.sh/prompt-engineering](https://roadmap.sh/prompt-engineering) (titled "Prompt & Context Engineering"), copied on 2026-11-26 (roadmap last updated 2026-11-21).

Topics are listed in the order the roadmap shows them. Names are as they appear there, with spelling typos fixed. Items marked *(L1–8)* overlap with a lesson you already did in the AI Engineer plan, so treat them as review.

---

## 1. Introduction
- [ ] Common Terminology
  - [ ] LLM
  - [ ] Tokens *(L1)*
  - [ ] Context Window *(L1)*
  - [ ] Fine-Tuning vs Prompt Eng.
  - [ ] RAG *(L4)*
  - [ ] Embeddings *(L4)*
  - [ ] Agent *(L6)*
  - [ ] Hallucination
- [ ] Prompt vs Context Engineering

## 2. LLM Basics
- [ ] Model Types
  - [ ] Reasoning Models
  - [ ] Open vs Closed Models
  - [ ] Model Size & Cost
  - [ ] Model Differences

## 3. Prompt Engineering Basics
- [ ] What is a Prompt?
- [ ] Prompt Structure
  - [ ] Delimiters & XML Tags
  - [ ] Prompt Templates
- [ ] How to Write Prompts

## 4. Prompting Approaches *(L2)*
- [ ] Zero-Shot
- [ ] One-Shot / Few-Shot
- [ ] System Prompting

## 5. Reasoning Techniques
- [ ] Step-by-Step Reasoning
  - [ ] Chain of Thought (CoT) *(L2)*
  - [ ] Tree of Thoughts (ToT)
- [ ] Improving Reliability
  - [ ] Self Consistency & Evaluation

## 6. Controlling Outputs
- [ ] Structured Outputs *(L2)*
- [ ] Output Limits
- [ ] API Parameters

## 7. Tools & Agents
- [ ] Tool Calling *(L3)*
- [ ] MCP *(L7)*
- [ ] Writing Tool Descriptions
- [ ] Effort Levels
- [ ] Spec-Driven Prompts
- [ ] Prompt Chaining
- [ ] Classification & Routing

## 8. Multimodal Inputs
- [ ] Multimodal Inputs (images, PDFs, audio as prompt input)

## 9. Context Engineering Basics: Anatomy of Context
- [ ] Context Sources
- [ ] Context Failure Modes *(L5)*
- [ ] What is a Context Layer?

## 10. Managing Context
- [ ] Retrieval
  - [ ] Context Grounding
  - [ ] Agentic Search
  - [ ] Just-in-Time Retrieval
- [ ] Memory *(L5)*
  - [ ] Memory & State
  - [ ] CLAUDE.md & AGENTS.md
- [ ] Keeping Context Lean
  - [ ] Context Compaction *(L5)*
  - [ ] Context Rot
- [ ] Context Across Agents
  - [ ] Context Isolation
  - [ ] Briefing Subagents
  - [ ] Multi-Agent Context Sharing
- [ ] Cost & Latency
  - [ ] Prompt Caching
  - [ ] Context Budgeting

## 11. Evaluation & Iteration
- [ ] Prompt Evaluation *(L8)*
  - [ ] Building Eval Sets
  - [ ] LLM-as-Judge
  - [ ] Regression Testing
- [ ] Context Evaluation
- [ ] Prompt Management
  - [ ] Prompt Versioning

## 12. Security & Safety
- [ ] Attacks
  - [ ] Prompt Injection *(L8)*
  - [ ] Indirect Prompt Injection
  - [ ] Jailbreaks
- [ ] Defenses
  - [ ] Output Validation
  - [ ] Agent & Tool Security
  - [ ] Context Security
