/**
 * cases.js — The three demonstration scenarios, ported from test_cases.py.
 *
 * Each case fires three prompts concurrently to exercise a different aspect
 * of vLLM's scheduler:
 *   A. Simple / Overlap    — short prompts, high word overlap (prefix caching).
 *   B. Medium / Mixed      — two short + one long outlier (uneven batching).
 *   C. Complex / Divergent — three long divergent prompts (PagedAttention).
 */

export const CASES = {
  A: {
    key: "A",
    name: "Case A — Simple / Overlap",
    description:
      "Three short prompts on identical topics with high word overlap. " +
      "Should demonstrate efficient continuous batching, and (if vLLM's " +
      "automatic prefix caching is active) reduced prefill time for the " +
      "second and third requests.",
    prompts: [
      "Explain quantum entanglement in two sentences.",
      "Explain quantum tunneling in two sentences.",
      "Explain quantum superposition in two sentences.",
    ],
    maxTokens: 120,
  },
  B: {
    key: "B",
    name: "Case B — Medium / Mixed",
    description:
      "Two short prompts on related networking topics plus one medium-length " +
      "outlier requesting a detailed multi-paragraph answer. Demonstrates how " +
      "continuous batching keeps the short requests moving while the long one " +
      "continues — and how throughput drops once the short requests finish and " +
      "the batch thins out.",
    prompts: [
      "Describe how DNS resolution works in three sentences.",
      "Describe how a load balancer distributes traffic in three sentences.",
      "Write a detailed technical explanation of how HTTPS works, covering the " +
        "TLS 1.3 handshake, certificate validation, session key derivation, and " +
        "the role of certificate authorities. Use at least four paragraphs.",
    ],
    maxTokens: 400,
  },
  C: {
    key: "C",
    name: "Case C — Complex / Divergent",
    description:
      "Three completely divergent, long-form prompts running concurrently. " +
      "This is the PagedAttention showcase — three independent long sequences " +
      "sharing the same physical block pool with no fragmentation. Watch the " +
      "GPU cache usage climb in the server metrics panel.",
    prompts: [
      "Write a 400-word analysis of the philosophical implications of free will " +
        "versus determinism, drawing on perspectives from modern neuroscience, " +
        "compatibilism, and classical philosophy.",
      "Compose a 400-word technical guide to building a microservices " +
        "architecture for a financial trading platform. Cover resilience " +
        "patterns, observability, regulatory considerations, and the tradeoffs " +
        "versus a monolithic approach.",
      "Write a 400-word fictional short story about a marine biologist who " +
        "discovers an intelligent species of cephalopod off the coast of " +
        "Norway. Include character development, plot tension, and a surprise " +
        "ending.",
    ],
    maxTokens: 600,
  },
};

export const CASE_KEYS = ["A", "B", "C"];
