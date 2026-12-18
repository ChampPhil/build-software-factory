import type { HarnessDriverId } from "@bsf/shared";
import type { ProviderPreset } from "./types.js";

/**
 * 16 first-class API-key provider presets (minimum 15+ supported out of the box).
 * Native engines (claude-code, codex, copilot, antigravity) handle the Big 4;
 * opencode handles all remaining providers + any custom OpenAI-compatible endpoint
 * with a single uniform headless JSON event stream.
 */
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "anthropic",
    label: "Anthropic (Claude Code)",
    defaultDriver: "claude-code",
    envVar: "ANTHROPIC_API_KEY",
    opencodePrefix: "anthropic",
    defaultModels: {
      chief_of_staff: "sonnet",
      builder: "opus",
      verifier: "sonnet",
      prose: "sonnet",
    },
    docsUrl: "https://console.anthropic.com/settings/keys",
  },
  {
    id: "openai",
    label: "OpenAI (Codex)",
    defaultDriver: "codex",
    envVar: "OPENAI_API_KEY",
    opencodePrefix: "openai",
    defaultModels: {
      chief_of_staff: "gpt-5.3-codex",
      builder: "gpt-5.3-codex",
      verifier: "gpt-5.3-codex",
      prose: "gpt-4.1-mini",
    },
    docsUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "gemini",
    label: "Google Gemini (AI Studio — free tier available)",
    defaultDriver: "antigravity",
    envVar: "GEMINI_API_KEY",
    opencodePrefix: "google",
    defaultModels: {
      chief_of_staff: "gemini-2.5-pro",
      builder: "gemini-2.5-pro",
      verifier: "gemini-2.5-flash",
      prose: "gemini-2.5-flash",
    },
    docsUrl: "https://aistudio.google.com/apikey",
  },
  {
    id: "github-copilot",
    label: "GitHub Copilot / Models (zero secrets — uses GITHUB_TOKEN)",
    defaultDriver: "copilot",
    envVar: "GITHUB_TOKEN",
    opencodePrefix: "github-copilot",
    defaultModels: {
      chief_of_staff: "claude-sonnet-4.5",
      builder: "claude-sonnet-4.5",
      verifier: "claude-sonnet-4.5",
      prose: "gpt-4.1-mini",
    },
    docsUrl: "https://github.com/settings/copilot",
  },
  {
    id: "openrouter",
    label: "OpenRouter (200+ models via one API key)",
    defaultDriver: "opencode",
    envVar: "OPENROUTER_API_KEY",
    opencodePrefix: "openrouter",
    defaultModels: {
      chief_of_staff: "anthropic/claude-sonnet-4.5",
      builder: "anthropic/claude-sonnet-4.5",
      verifier: "anthropic/claude-sonnet-4.5",
      prose: "google/gemini-2.5-flash",
    },
    docsUrl: "https://openrouter.ai/keys",
  },
  {
    id: "xai",
    label: "xAI (Grok)",
    defaultDriver: "opencode",
    envVar: "XAI_API_KEY",
    opencodePrefix: "xai",
    defaultModels: {
      chief_of_staff: "grok-4",
      builder: "grok-4",
      verifier: "grok-4",
      prose: "grok-3-mini",
    },
    docsUrl: "https://console.x.ai/",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    defaultDriver: "opencode",
    envVar: "DEEPSEEK_API_KEY",
    opencodePrefix: "deepseek",
    defaultModels: {
      chief_of_staff: "deepseek-reasoner",
      builder: "deepseek-reasoner",
      verifier: "deepseek-chat",
      prose: "deepseek-chat",
    },
    docsUrl: "https://platform.deepseek.com/api_keys",
  },
  {
    id: "mistral",
    label: "Mistral AI",
    defaultDriver: "opencode",
    envVar: "MISTRAL_API_KEY",
    opencodePrefix: "mistral",
    defaultModels: {
      chief_of_staff: "devstral-medium",
      builder: "devstral-medium",
      verifier: "mistral-medium-latest",
      prose: "mistral-small-latest",
    },
    docsUrl: "https://console.mistral.ai/api-keys/",
  },
  {
    id: "groq",
    label: "Groq",
    defaultDriver: "opencode",
    envVar: "GROQ_API_KEY",
    opencodePrefix: "groq",
    defaultModels: {
      chief_of_staff: "llama-3.3-70b-versatile",
      builder: "llama-3.3-70b-versatile",
      verifier: "llama-3.3-70b-versatile",
      prose: "llama-3.1-8b-instant",
    },
    docsUrl: "https://console.groq.com/keys",
  },
  {
    id: "together",
    label: "Together AI",
    defaultDriver: "opencode",
    envVar: "TOGETHER_API_KEY",
    opencodePrefix: "togetherai",
    defaultModels: {
      chief_of_staff: "Qwen/Qwen3-Coder-480B-A35B-Instruct-FP8",
      builder: "Qwen/Qwen3-Coder-480B-A35B-Instruct-FP8",
      verifier: "deepseek-ai/DeepSeek-V3",
      prose: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    },
    docsUrl: "https://api.together.xyz/settings/api-keys",
  },
  {
    id: "fireworks",
    label: "Fireworks AI",
    defaultDriver: "opencode",
    envVar: "FIREWORKS_API_KEY",
    opencodePrefix: "fireworks-ai",
    defaultModels: {
      chief_of_staff: "accounts/fireworks/models/qwen3-coder-480b-a35b-instruct",
      builder: "accounts/fireworks/models/qwen3-coder-480b-a35b-instruct",
      verifier: "accounts/fireworks/models/deepseek-v3",
      prose: "accounts/fireworks/models/llama-v3p3-70b-instruct",
    },
    docsUrl: "https://fireworks.ai/account/api-keys",
  },
  {
    id: "cerebras",
    label: "Cerebras",
    defaultDriver: "opencode",
    envVar: "CEREBRAS_API_KEY",
    opencodePrefix: "cerebras",
    defaultModels: {
      chief_of_staff: "qwen-3-coder-480b",
      builder: "qwen-3-coder-480b",
      verifier: "llama-3.3-70b",
      prose: "llama-3.1-8b",
    },
    docsUrl: "https://cloud.cerebras.ai/",
  },
  {
    id: "bedrock",
    label: "AWS Bedrock",
    defaultDriver: "opencode",
    envVar: "AWS_BEARER_TOKEN_BEDROCK",
    opencodePrefix: "amazon-bedrock",
    defaultModels: {
      chief_of_staff: "anthropic.claude-sonnet-4-5-20250929-v1:0",
      builder: "anthropic.claude-sonnet-4-5-20250929-v1:0",
      verifier: "anthropic.claude-sonnet-4-5-20250929-v1:0",
      prose: "anthropic.claude-3-5-haiku-20241022-v1:0",
    },
    docsUrl: "https://console.aws.amazon.com/bedrock/",
  },
  {
    id: "vertex",
    label: "Google Cloud Vertex AI",
    defaultDriver: "opencode",
    // Vertex signs in with a Google service account file (Application Default Credentials), not an API key.
    envVar: "GOOGLE_APPLICATION_CREDENTIALS",
    secretIsFile: true,
    opencodePrefix: "google-vertex",
    defaultModels: {
      chief_of_staff: "gemini-2.5-pro",
      builder: "gemini-2.5-pro",
      verifier: "gemini-2.5-flash",
      prose: "gemini-2.5-flash",
    },
    docsUrl: "https://console.cloud.google.com/vertex-ai",
  },
  {
    id: "azure",
    label: "Azure OpenAI / Microsoft Foundry",
    defaultDriver: "opencode",
    // OpenCode reads the key from AZURE_API_KEY and the resource name from AZURE_RESOURCE_NAME.
    envVar: "AZURE_API_KEY",
    baseUrlNameEnvVar: "AZURE_RESOURCE_NAME",
    opencodePrefix: "azure",
    defaultModels: {
      chief_of_staff: "gpt-5",
      builder: "gpt-5",
      verifier: "gpt-4.1",
      prose: "gpt-4.1-mini",
    },
    requiresBaseUrl: true,
    docsUrl: "https://ai.azure.com/",
  },
  {
    id: "custom-openai",
    label: "Custom OpenAI-Compatible (Ollama, vLLM, LiteLLM, Corporate Gateway)",
    defaultDriver: "opencode",
    envVar: "OPENAI_API_KEY",
    opencodePrefix: "custom-openai",
    defaultModels: {
      chief_of_staff: "gpt-4o",
      builder: "gpt-4o",
      verifier: "gpt-4o-mini",
      prose: "gpt-4o-mini",
    },
    requiresBaseUrl: true,
    docsUrl: "https://opencode.ai/docs/providers/",
  },
];

export function findProviderPreset(id: string | undefined): ProviderPreset | undefined {
  if (!id) return undefined;
  const norm = id.trim().toLowerCase();
  return PROVIDER_PRESETS.find((p) => p.id === norm);
}

export function defaultProviderForDriver(driver: HarnessDriverId): string {
  switch (driver) {
    case "claude-code": return "anthropic";
    case "codex": return "openai";
    case "copilot": return "github-copilot";
    case "antigravity": return "gemini";
    case "opencode": return "openrouter";
  }
}
