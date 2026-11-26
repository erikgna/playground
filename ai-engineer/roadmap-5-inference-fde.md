# Roadmap 5: Inference Engineering & Forward Deployed Engineer

Sources, copied on 2026-11-26:
- Part A: [roadmap.sh/inference-engineering](https://roadmap.sh/inference-engineering) (roadmap last updated 2026-11-20)
- Part B: [roadmap.sh/forward-deployed-engineer](https://roadmap.sh/forward-deployed-engineer) (roadmap last updated 2026-11-20)

Topics are listed in the order each roadmap shows them, with spelling typos fixed. Follow Part A only if you want to serve models yourself. Follow Part B only if you want to build AI features embedded with client teams.

---

# Part A: Inference Engineering

## 1. Introduction
- [ ] Open vs Closed Models
- [ ] Inference vs Training
- [ ] Shared vs Dedicated Inference
- [ ] The Inference Stack
- [ ] Basic Terminology
  - [ ] Latency Metrics: Time to First Token, Tokens Per Second, Inter-Token Latency, Latency vs Throughput, Latency Percentiles, End-to-End Metrics, Real-Time Factor
  - [ ] Inference Phases: Prefill & Decode Phases, Online vs Offline Inference, Asynchronous Inference
  - [ ] Application Context: AI-Native Applications, Consumer vs B2B, Reasoning Models
  - [ ] Model Strategy: Model Selection, Model Evaluation, Fine-Tuning, Distillation

## 2. Models & Performance
- [ ] Neural Networks
  - [ ] Encoder-Decoder Architecture
- [ ] Large Language Models
  - [ ] Transformer Blocks
  - [ ] Attention Mechanism
  - [ ] KV Cache
  - [ ] Mixture of Experts (MoE)
- [ ] Image & Video Models
  - [ ] Diffusion Models
  - [ ] Image Generation Architecture
  - [ ] Few-Step Image Generation
  - [ ] Video Generation Models
- [ ] Bottleneck Analysis
  - [ ] Ops:Byte Ratio
  - [ ] Arithmetic Intensity
  - [ ] Roofline Model
  - [ ] LLM Bottlenecks
  - [ ] Image & Video Bottlenecks
- [ ] Attention Optimization
  - [ ] FlashAttention
  - [ ] PagedAttention
  - [ ] Attention Variants

## 3. Hardware
- [ ] GPU Architecture
  - [ ] Compute
  - [ ] Memory
  - [ ] Instances & Interconnects
  - [ ] Sizing & Procurement
- [ ] GPU Models
  - [ ] NVIDIA: Hopper, Blackwell, Grace & Vera
  - [ ] Other Accelerators
- [ ] Local & Edge Inference
  - [ ] Desktop Inference
  - [ ] Mobile Inference

## 4. Software
- [ ] CUDA
  - [ ] Kernel Selection & Fusion
  - [ ] Writing Custom Kernels
- [ ] Frameworks & Libraries
  - [ ] PyTorch
  - [ ] Transformers & Diffusers
- [ ] Model Formats & Runtimes
  - [ ] safetensors
  - [ ] TensorRT
  - [ ] ONNX Runtime
- [ ] Inference Engines
  - [ ] vLLM
  - [ ] SGLang
  - [ ] TensorRT-LLM
  - [ ] NVIDIA Dynamo
- [ ] Benchmarking & Profiling
  - [ ] Performance Benchmarking: AIPerf, Locust, SGLang Genai-bench
  - [ ] Profiling Performance

## 5. Inference Techniques
- [ ] Quantization
  - [ ] Quantization-Aware Training
  - [ ] Post-Training Quantization
  - [ ] ModelOpt
  - [ ] Measuring Quality Impact
- [ ] Speculative Decoding
  - [ ] Speculation Algorithms: Draft-Target Decoding, EAGLE, N-gram
  - [ ] Structured Outputs
  - [ ] Constrained Decoding
- [ ] Caching
  - [ ] Caching Approaches
  - [ ] KV Cache Storage
  - [ ] Cache-Aware Routing
  - [ ] Long Context Handling
- [ ] Model Parallelism
  - [ ] Pipeline Parallelism
  - [ ] Tensor Parallelism
  - [ ] Expert Parallelism
  - [ ] Multi-Node Inference
- [ ] Disaggregation
  - [ ] NVIDIA Dynamo

## 6. Inference Beyond LLMs
- [ ] Vision Language Models
  - [ ] Video Processing for VLMs
  - [ ] Omni-Modal Models
- [ ] Embedding Models
  - [ ] Embedding Architectures: BERT-style models, LLM-based models
  - [ ] Embedding Model Inference
- [ ] Speech
  - [ ] Voice Activity Detection
  - [ ] Automatic Speech Recognition
  - [ ] Text-to-Speech (TTS)
  - [ ] Streaming TTS
  - [ ] Speech-to-Speech Models
- [ ] Image & Video Generation
  - [ ] Image Generation Inference
  - [ ] Video Generation Inference

## 7. Production
- [ ] Containerization
  - [ ] Dependency Management
  - [ ] NIMs
- [ ] Autoscaling
  - [ ] Continuous Batching
  - [ ] Cold Starts
  - [ ] Routing & Load Balancing
  - [ ] LoRA-Aware Routing
  - [ ] Request Queueing
  - [ ] Scale to Zero
  - [ ] Independent Component Scaling
- [ ] Multi-Cloud
  - [ ] GPU Procurement
  - [ ] Capacity Management
  - [ ] Geo-Aware Load Balancing
- [ ] Testing & Deployment
  - [ ] Security and Compliance
  - [ ] Zero-Downtime Deployments
  - [ ] Cost Estimation
  - [ ] Observability

---

# Part B: Forward Deployed Engineer (FDE)

## 1. Introduction
- [ ] From X to FDE
- [ ] Roles & Responsibilities
- [ ] FDE Tiers
- [ ] FDE Glossary
  - [ ] Delta
  - [ ] UAT
  - [ ] Last-Mile Integration
  - [ ] Day 2 Operations
  - [ ] Productized Consulting
  - [ ] Embedded Engineering

## 2. Computer Science Basics
- [ ] Learn a Language
  - [ ] Python
  - [ ] JavaScript / TypeScript
  - [ ] Java / Scala
  - [ ] Go
  - [ ] Rust
  - [ ] C++
- [ ] DSA & System Design
- [ ] Git & GitHub
- [ ] Linux Skills

## 3. Full Stack Development
- [ ] Frontend Skills
  - [ ] HTML
  - [ ] CSS
  - [ ] JavaScript
  - [ ] React
- [ ] Backend Skills
  - [ ] SQL
  - [ ] Node.js
  - [ ] PostgreSQL
  - [ ] NoSQL DBs
  - [ ] API Design
  - [ ] GraphQL

## 4. Data Engineering
- [ ] Data Engineering Skills
  - [ ] Data Modeling
  - [ ] Data Pipelines
  - [ ] Data Warehouses
  - [ ] Spark
  - [ ] Airflow

## 5. AI Engineering
- [ ] AI Engineering Skills
  - [ ] LLM Fundamentals
  - [ ] Prompt Engineering
  - [ ] Context Engineering
  - [ ] RAGs
  - [ ] Vector DBs
  - [ ] Choosing Model Providers
  - [ ] Prompt Management
- [ ] AI Agents
  - [ ] Agent Architectures
  - [ ] Tools & Functions
  - [ ] Memory & State
  - [ ] MCP
  - [ ] Multi-Agents
- [ ] Vibe Coding (AI-Assisted Coding Tools)
  - [ ] Claude Code
  - [ ] Codex
  - [ ] Gemini
  - [ ] Cursor
  - [ ] OpenClaw
  - [ ] OpenCode
- [ ] Integration Engineering
  - [ ] Working with Legacy Systems

## 6. DevOps & Cloud Skills
- [ ] Cloud Platforms
  - [ ] AWS
  - [ ] GCP
  - [ ] Azure
  - [ ] Terraform
- [ ] Containers
  - [ ] Docker
  - [ ] Kubernetes
- [ ] DevOps Skills
  - [ ] DevSecOps

## 7. Production AI Systems
- [ ] Observability
  - [ ] Building Eval Pipelines
  - [ ] Debugging Agent Logic
  - [ ] Inference Optimization
- [ ] Security
  - [ ] API Security
  - [ ] Authentication
  - [ ] AI Governance
  - [ ] Data Privacy & Compliance
- [ ] MLOps

## 8. Customer Delivery & Field Skills
- [ ] Discovery & Scoping
  - [ ] Requirements Gathering
  - [ ] Scoping & Sequencing
  - [ ] Scope, Speed, Quality
- [ ] Business Acumen
  - [ ] Enterprise Workflow
  - [ ] ROI & AI Impact
  - [ ] Stakeholder Management
  - [ ] Product Feedback Loop
  - [ ] Time-to-Value
- [ ] Communication
  - [ ] Technical Writing
  - [ ] Executive Reporting
