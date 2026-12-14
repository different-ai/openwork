import type { CompareSource } from "./compare";
import type { FaqEntry } from "./faq";
import type { GuideSection } from "./guides";

export const OPEN_SOURCE_CLAUDE_PATH = "/alternatives/open-source-claude";
export const OPEN_SOURCE_CLAUDE_URL = `https://openworklabs.com${OPEN_SOURCE_CLAUDE_PATH}`;
const IS_CLAUDE_OPEN_SOURCE_PATH = "/guides/open-source-claude";

export const openSourceClaudeCheckedAt = "2026-12-02";

export function checkedDate(iso: string = openSourceClaudeCheckedAt): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC"
  });
}

export const openSourceClaudeHeading = "Open-source Claude alternatives";

export const openSourceClaudeAnswer =
  "Claude's models and apps are closed. These open-weight models and open-source apps can stand in, and you can run them on your own computer or with your own API keys.";

export const isClaudeOpenSource = {
  text: "Is Claude itself open source? No: Anthropic does not publish Claude's weights.",
  link: { label: "What is open and what is not", href: IS_CLAUDE_OPEN_SOURCE_PATH }
};

export const claudeForOpenSourceNote = {
  text: "Looking for Claude for Open Source? That is Anthropic's program for open-source maintainers, not an open-source Claude.",
  link: { label: "Anthropic's page", href: "https://claude.com/contact-sales/claude-for-oss" }
};

export type OpenWeightModel = {
  id: string;
  family: string;
  maker: string;
  models: string;
  licence: string;
  hasApacheOrMitModel: boolean;
  licenceNote?: string;
  goodAt: string;
  ollama: { command: string; note: string; cloudOnly?: true };
  sources: CompareSource[];
};

export const modelsHeading = "Open-weight models you can run instead of Claude";

export const modelsIntro =
  "Open weights means you can download the model and run it yourself. It does not always mean open source: several of these use custom licences with conditions on attribution, revenue, or hosting. Read the licence before you build a product on one.";

export const openWeightModels: OpenWeightModel[] = [
  {
    id: "meta",
    family: "Llama 4 and Muse Spark Open",
    maker: "Meta",
    models: "Llama 4 Scout (109B total, 17B active), Llama 4 Maverick (400B total, 17B active), and Muse Spark Open (816B total, 42B active)",
    licence: "Llama 4 Community License; Muse Model License",
    hasApacheOrMitModel: false,
    licenceNote:
      "Both licences are custom. Llama 4: companies with more than 700 million monthly active users need a separate licence, products must show \"Built with Llama\", and the multimodal rights are not granted to people or companies based in the EU. Muse Spark Open: products must credit \"Built with Muse Spark Open\", and a Model-as-a-Service business with more than $20 million in yearly revenue needs an agreement with Meta.",
    goodAt:
      "Llama 4 takes text and images, and Meta lists assistant-style chat and visual reasoning as its intended uses. Scout has a 10M-token context window and Maverick 1M. Muse Spark Open, released in October 2026, is built for coding and agentic work, with a 1M-token context. Downloads on Hugging Face need you to accept Meta's terms first.",
    ollama: {
      command: "ollama pull llama4:scout",
      note: "67 GB download. Muse Spark Open is cloud only on Ollama."
    },
    sources: [
      { label: "Llama 4 model card", href: "https://github.com/meta-llama/llama-models/blob/main/models/llama4/MODEL_CARD.md" },
      { label: "Llama 4 licence", href: "https://github.com/meta-llama/llama-models/blob/main/models/llama4/LICENSE" },
      { label: "Llama 4 use policy", href: "https://www.llama.com/llama4/use-policy/" },
      { label: "Llama 4 Scout on Hugging Face", href: "https://huggingface.co/meta-llama/Llama-4-Scout-17B-16E-Instruct" },
      { label: "Muse Spark Open model card", href: "https://huggingface.co/meta-models/Muse-Spark-Open-816B-A42B" },
      { label: "Llama 4 on Ollama", href: "https://ollama.com/library/llama4" }
    ]
  },
  {
    id: "qwen",
    family: "Qwen3.8",
    maker: "Alibaba's Qwen team",
    models: "Qwen3.8-27B, plus the larger Qwen3.8-Flash-Next and Qwen3.8-2.4T-A95B",
    licence: "Apache 2.0 (27B); Qwen Community License 1.0 (Flash-Next); Qwen3.8-Max License (2.4T-A95B)",
    hasApacheOrMitModel: true,
    licenceNote:
      "The larger models use custom licences. Flash-Next needs a separate licence from Qwen for any Model-as-a-Service or AI coding or office assistant business, and 2.4T-A95B needs one when that business has more than $50 million in yearly revenue.",
    goodAt:
      "Qwen lists coding, professional work, research, and long-horizon agentic tasks. Qwen3.8-27B is a dense model that also understands images and video, with a 262,144-token native context. Qwen's own hosted API is Qwen Cloud.",
    ollama: { command: "ollama pull qwen3.8:27b", note: "18 GB download." },
    sources: [
      { label: "Qwen3.8-27B model card", href: "https://huggingface.co/Qwen/Qwen3.8-27B" },
      { label: "Flash-Next licence", href: "https://huggingface.co/Qwen/Qwen3.8-Flash-Next/blob/main/LICENSE" },
      { label: "2.4T-A95B licence", href: "https://huggingface.co/Qwen/Qwen3.8-2.4T-A95B/blob/main/LICENSE" },
      { label: "Qwen Cloud", href: "https://www.qwencloud.com/models/qwen3.8-max" },
      { label: "Qwen3.8 on Ollama", href: "https://ollama.com/library/qwen3.8" }
    ]
  },
  {
    id: "deepseek",
    family: "DeepSeek V4",
    maker: "DeepSeek",
    models: "DeepSeek-V4.1-Flash and DeepSeek-V4-Pro",
    licence: "MIT, for the code and the weights",
    hasApacheOrMitModel: true,
    goodAt:
      "V4.1-Flash is a multimodal mixture-of-experts model with 552B backbone parameters and contexts of up to 1M tokens. DeepSeek describes the V4-Pro release from August 2026 as having greatly enhanced agentic capabilities. DeepSeek also sells V4 access through its own API.",
    ollama: {
      command: "ollama run deepseek-v4.1-flash:cloud",
      note: "Cloud only on Ollama: it runs on Ollama's servers.",
      cloudOnly: true
    },
    sources: [
      { label: "V4.1-Flash model card", href: "https://huggingface.co/deepseek-ai/DeepSeek-V4.1-Flash" },
      { label: "V4-Pro model card", href: "https://huggingface.co/deepseek-ai/DeepSeek-V4-Pro-0813" },
      { label: "DeepSeek API", href: "https://api-docs.deepseek.com" },
      { label: "V4.1-Flash on Ollama", href: "https://ollama.com/library/deepseek-v4.1-flash" }
    ]
  },
  {
    id: "mistral",
    family: "Mistral Small 4, Medium 3.5, and Large 4",
    maker: "Mistral AI",
    models: "Mistral Small 4 (119B total, 6.5B active), Mistral Medium 3.5 (128B), and Mistral Large 4 (1T)",
    licence: "Apache 2.0 (Small 4); Modified MIT (Medium 3.5); Mistral Ecosystem Open-Weight License (Large 4)",
    hasApacheOrMitModel: true,
    licenceNote:
      "Medium 3.5 grants no rights to a company with more than $20 million in monthly revenue. Large 4 needs a commercial licence from Mistral for any Model-as-a-Service business.",
    goodAt:
      "Small 4 combines instruction, reasoning, and coding in one model, reads images, and has a 256k context. Mistral says Large 4 does especially well on cybersecurity, finance, and law work, and is fluent in 160+ languages. Large 4 is also on Mistral's API.",
    ollama: {
      command: "ollama pull mistral-small3.2",
      note: "15 GB download of Mistral Small 3.2, the previous Apache 2.0 Small model. Small 4 is not in Ollama's library, and Large 4 is cloud only."
    },
    sources: [
      { label: "Small 4 model card", href: "https://huggingface.co/mistralai/Mistral-Small-4-119B-2603" },
      { label: "Medium 3.5 licence", href: "https://huggingface.co/mistralai/Mistral-Medium-3.5-128B/blob/main/LICENSE" },
      { label: "Large 4 model card", href: "https://huggingface.co/mistralai/Mistral-Large-4-1T-A52B" },
      { label: "Small 3.2 model card", href: "https://huggingface.co/mistralai/Mistral-Small-3.2-24B-Instruct-2506" },
      { label: "Small 3.2 on Ollama", href: "https://ollama.com/library/mistral-small3.2" }
    ]
  },
  {
    id: "gpt-oss",
    family: "gpt-oss",
    maker: "OpenAI",
    models: "gpt-oss-120b (117B total, 5.1B active) and gpt-oss-20b (21B total, 3.6B active)",
    licence: "Apache 2.0",
    hasApacheOrMitModel: true,
    goodAt:
      "OpenAI built them for reasoning and agentic tasks, with function calling, structured outputs, and adjustable reasoning effort. gpt-oss-120b fits on one 80 GB GPU, and gpt-oss-20b runs within 16 GB of memory.",
    ollama: { command: "ollama pull gpt-oss:20b", note: "14 GB download. gpt-oss:120b is 65 GB." },
    sources: [
      { label: "gpt-oss-120b model card", href: "https://huggingface.co/openai/gpt-oss-120b" },
      { label: "OpenAI open models", href: "https://openai.com/open-models" },
      { label: "gpt-oss on Ollama", href: "https://ollama.com/library/gpt-oss" }
    ]
  },
  {
    id: "kimi",
    family: "Kimi K3 and K2.6",
    maker: "Moonshot AI",
    models: "Kimi K3 (2.8T total, 104B active), Kimi K3.1 Pro, and Kimi K2.6 (1T total, 32B active)",
    licence: "Kimi K3 License and Kimi K3.1 Pro License; Modified MIT (K2.6)",
    hasApacheOrMitModel: false,
    licenceNote:
      "All three ask products with more than 100 million monthly active users or $20 million in monthly revenue to show the model's name. The K3 licences also require an agreement with Moonshot AI for a Model-as-a-Service business with more than $20 million in yearly revenue.",
    goodAt:
      "Moonshot built Kimi K3 for long-horizon coding, knowledge work, and reasoning. It reads text, images, and video, with a 1M-token context, and K3.1 Pro is post-trained from it. K2.6 targets long-horizon coding and agent swarms, with a 256K context. Moonshot also sells access through its Kimi API.",
    ollama: {
      command: "ollama run kimi-k3:cloud",
      note: "Cloud only on Ollama: it runs on Ollama's servers.",
      cloudOnly: true
    },
    sources: [
      { label: "Kimi K3 model card", href: "https://huggingface.co/moonshotai/Kimi-K3" },
      { label: "Kimi K3 licence", href: "https://huggingface.co/moonshotai/Kimi-K3/blob/main/LICENSE" },
      { label: "Kimi K2.6 model card", href: "https://huggingface.co/moonshotai/Kimi-K2.6" },
      { label: "Kimi API", href: "https://platform.kimi.ai/docs/api/chat" },
      { label: "Kimi K3 on Ollama", href: "https://ollama.com/library/kimi-k3" }
    ]
  },
  {
    id: "glm",
    family: "GLM-5",
    maker: "Z.ai",
    models: "GLM-5.2, GLM-5.3, and GLM-5.3-Flash (320B total, 18B active)",
    licence: "MIT (GLM-5.2 and GLM-5.3-Flash); GLM-5.3 License (GLM-5.3)",
    hasApacheOrMitModel: true,
    licenceNote:
      "The GLM-5.3 licence asks a Model-as-a-Service business with more than $10 billion in yearly revenue to pass a Z.ai security review first.",
    goodAt:
      "Z.ai calls GLM-5.2 its flagship for long-horizon tasks, with a 1M-token context and coding at several effort levels. GLM-5.3-Flash is the first natively multimodal model in the GLM-5 series. Z.ai also sells access through its API.",
    ollama: {
      command: "ollama run glm-5.2:cloud",
      note: "Cloud only on Ollama: it runs on Ollama's servers.",
      cloudOnly: true
    },
    sources: [
      { label: "GLM-5.2 model card", href: "https://huggingface.co/zai-org/GLM-5.2" },
      { label: "GLM-5.3-Flash model card", href: "https://huggingface.co/zai-org/GLM-5.3-Flash" },
      { label: "GLM-5.3 licence", href: "https://huggingface.co/zai-org/GLM-5.3/blob/main/LICENSE" },
      { label: "Z.ai API", href: "https://docs.z.ai/guides/overview/pricing" },
      { label: "GLM-5.2 on Ollama", href: "https://ollama.com/library/glm-5.2" }
    ]
  },
  {
    id: "gemma",
    family: "Gemma 4",
    maker: "Google DeepMind",
    models: "Gemma 4 E2B, E4B, 12B, 26B A4B, and 31B",
    licence: "Apache 2.0",
    hasApacheOrMitModel: true,
    goodAt:
      "Google sized them for everything from phones and laptops (E2B, E4B) to GPUs and workstations (12B to 31B). It lists reasoning, coding, function calling, and image input, with up to 256K context.",
    ollama: { command: "ollama pull gemma4", note: "6.6 to 9.5 GB download (E4B). gemma4:31b is 19 to 20 GB." },
    sources: [
      { label: "Gemma 4 31B model card", href: "https://huggingface.co/google/gemma-4-31B-it" },
      { label: "Gemma 4 licence", href: "https://ai.google.dev/gemma/docs/gemma_4_license" },
      { label: "Gemma 4 on Ollama", href: "https://ollama.com/library/gemma4" }
    ]
  }
];

export const modelsTable: GuideSection = {
  id: "models-at-a-glance",
  heading: "At a glance",
  table: {
    caption: "Open-weight models, their licences, and how to run them with Ollama",
    columns: ["Model", "Maker", "Apache 2.0 or MIT?", "With Ollama"],
    rows: openWeightModels.map((model) => [
      model.family,
      model.maker,
      model.hasApacheOrMitModel ? "Yes" : "No, custom",
      model.ollama.cloudOnly ? "Cloud only" : "Local"
    ])
  }
};

export type ClaudeAppAlternative = {
  name: string;
  status: "Open source" | "Custom licence" | "Not open source";
  licence: string;
  kind: string;
  summary: string;
  fit: string;
  sources: CompareSource[];
};

export const appsHeading = "Open-source apps that replace the Claude app";

export const appsIntro =
  "The model is half of it. These apps give you the chat window, files, and tools, on a model you choose. Each one is described from its own pages.";

export const claudeAppAlternatives: ClaudeAppAlternative[] = [
  {
    name: "OpenWork",
    status: "Open source",
    licence: "MIT (desktop app)",
    kind: "Desktop app for macOS, Windows, and Linux",
    summary:
      "The open-source alternative to Claude Cowork: an agent that works on the files in a folder you choose, with skills, MCP servers, and scheduled tasks. Use Claude with your own key, any of 50+ providers, or a local model through its built-in Ollama screen.",
    fit: "You want an agent that does work on your files, not only chat, on any model.",
    sources: [
      { label: "OpenWork on GitHub", href: "https://github.com/different-ai/openwork" },
      { label: "Use local models", href: "/docs/start-here/connect-your-stack/use-local-models" }
    ]
  },
  {
    name: "Open WebUI",
    status: "Custom licence",
    licence: "Open WebUI License: BSD-3-Clause terms plus a branding clause",
    kind: "Self-hosted web app, plus a desktop app",
    summary:
      "A self-hosted AI platform built to run fully offline. Connect local models through Ollama or any OpenAI-compatible API. Install it with pip or Docker, or use the desktop app for macOS, Windows, and Linux. Deployments with more than 50 users in 30 days must keep the Open WebUI branding unless they have permission or an enterprise licence.",
    fit: "You want a ChatGPT-style web interface for Ollama that you host yourself.",
    sources: [
      { label: "Open WebUI on GitHub", href: "https://github.com/open-webui/open-webui" },
      { label: "Open WebUI licence", href: "https://github.com/open-webui/open-webui/blob/main/LICENSE" }
    ]
  },
  {
    name: "LibreChat",
    status: "Open source",
    licence: "MIT",
    kind: "Self-hosted web app",
    summary:
      "A self-hosted chat platform for many providers, including Anthropic, OpenAI, Google, Ollama, and any OpenAI-compatible API. It adds agents, MCP servers, skills, a code interpreter, and multi-user sign-in with OAuth2, LDAP, or email.",
    fit: "You want one shared chat app for a team, run on your own server.",
    sources: [
      { label: "LibreChat on GitHub", href: "https://github.com/LibreChat-AI/LibreChat" },
      { label: "LibreChat docs", href: "https://www.librechat.ai/docs" }
    ]
  },
  {
    name: "Jan",
    status: "Open source",
    licence: "Apache 2.0",
    kind: "Desktop app for Windows, macOS, and Linux",
    summary:
      "Downloads and runs models such as Llama, Gemma, Qwen, and gpt-oss from Hugging Face, fully offline if you want. It also connects to cloud providers, including Anthropic, supports MCP, and serves an OpenAI-compatible API on localhost:1337.",
    fit: "You want a ChatGPT-like desktop app that runs models offline.",
    sources: [
      { label: "Jan on GitHub", href: "https://github.com/janhq/jan" },
      { label: "Jan licence", href: "https://github.com/janhq/jan/blob/main/LICENSE" }
    ]
  },
  {
    name: "AnythingLLM",
    status: "Open source",
    licence: "MIT",
    kind: "Desktop app, or a Docker server",
    summary:
      "Chat with your documents and run agents on local or cloud models, including Anthropic's. It has a built-in local model engine based on llama.cpp, MCP support, scheduled tasks, and multi-user permissions in the Docker version.",
    fit: "You mostly want to chat with a library of your own documents.",
    sources: [{ label: "AnythingLLM on GitHub", href: "https://github.com/Mintplex-Labs/anything-llm" }]
  },
  {
    name: "LM Studio",
    status: "Not open source",
    licence: "Free under LM Studio's app terms. Its lms command-line tool is MIT.",
    kind: "Desktop app for macOS, Windows, and Linux",
    summary:
      "Finds, downloads, and runs llama.cpp and MLX models, connects MCP servers, and serves OpenAI-compatible and Anthropic-compatible APIs for other apps. Running local models is free.",
    fit: "You want a polished app to download and serve local models, and do not need open source.",
    sources: [
      { label: "LM Studio docs", href: "https://lmstudio.ai/docs/app" },
      { label: "LM Studio server", href: "https://lmstudio.ai/docs/developer/core/server" },
      { label: "LM Studio pricing", href: "https://lmstudio.ai/pricing" },
      { label: "LM Studio app terms", href: "https://lmstudio.ai/app-terms" },
      { label: "lms on GitHub", href: "https://github.com/lmstudio-ai/lms" }
    ]
  }
];

export const runSections: GuideSection[] = [
  {
    id: "run-locally",
    heading: "Run a model on your computer with Ollama",
    paragraphs: [
      "Ollama is a free, MIT-licensed tool for macOS, Windows, and Linux that downloads open-weight models and runs them on your machine. Once a model is downloaded it needs no internet connection. Model names that end in :cloud run on Ollama's servers instead, and need an Ollama account."
    ],
    steps: [
      {
        title: "Install Ollama",
        body: "On macOS or Linux, run the install script. On Windows, download the installer from ollama.com.",
        code: "curl -fsSL https://ollama.com/install.sh | sh"
      },
      {
        title: "Download a model",
        body: "Pick one from the table above. gpt-oss:20b is a 14 GB download, and gemma4 is smaller.",
        code: "ollama pull gpt-oss:20b"
      },
      {
        title: "Try it in the terminal",
        body: "Send a prompt to check that the model works.",
        code: "ollama run gpt-oss:20b"
      },
      {
        title: "Use it in an app",
        body: "In OpenWork, open Settings › Ollama, pick the model, and click Add to workspace. Other apps can use Ollama's OpenAI-compatible API at http://localhost:11434/v1."
      }
    ],
    sources: [
      { label: "Ollama on GitHub", href: "https://github.com/ollama/ollama" },
      { label: "Ollama download", href: "https://ollama.com/download" },
      { label: "Ollama OpenAI compatibility", href: "https://docs.ollama.com/api/openai-compatibility" },
      { label: "Ollama cloud models", href: "https://docs.ollama.com/cloud" },
      { label: "OpenWork: use local models", href: "/docs/start-here/connect-your-stack/use-local-models" }
    ]
  },
  {
    id: "own-keys",
    heading: "Use an open model with your own API key",
    paragraphs: [
      "No GPU? The model makers sell API access, and so do routers that carry many models. OpenWork's provider list comes from the OpenCode model catalog, which includes DeepSeek, Moonshot AI, Z.AI, Mistral, Alibaba, OpenRouter, and Ollama Cloud."
    ],
    steps: [
      {
        title: "Create an API key",
        body: "With the model maker, such as DeepSeek, Moonshot AI for Kimi, Z.ai for GLM, or Mistral, or with a router such as OpenRouter."
      },
      {
        title: "Connect it",
        body: "In OpenWork, open Settings › AI Providers › Connect provider, search for the provider, and paste the key."
      },
      {
        title: "Pick the model",
        body: "Choose it in the chat's model picker. You can switch models for any chat, including back to Claude."
      }
    ],
    sources: [
      { label: "OpenCode providers", href: "https://opencode.ai/docs/providers/" },
      { label: "models.dev catalog", href: "https://models.dev" },
      { label: "OpenWork: add a custom LLM", href: "/docs/start-here/connect-your-stack/add-a-custom-llm" },
      { label: "OpenRouter models", href: "https://openrouter.ai/models" }
    ]
  },
  {
    id: "own-server",
    heading: "Run a model on your own server",
    paragraphs: [
      "For a team, serve the weights on a GPU server with vLLM or SGLang, which the gpt-oss, Qwen, and Mistral model cards list, and point apps at the server's OpenAI-compatible API."
    ],
    steps: [
      {
        title: "Serve the model",
        body: "This is the command from the gpt-oss model card. Hugging Face's vLLM instructions for the model then call it at http://localhost:8000/v1.",
        code: "vllm serve openai/gpt-oss-20b"
      },
      {
        title: "Add it to OpenWork",
        body: "Add the server to opencode.jsonc in your workspace folder, then run Reload OpenCode config.",
        code: `{
  "provider": {
    "my-server": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "My server",
      "options": { "baseURL": "http://localhost:8000/v1" },
      "models": { "openai/gpt-oss-20b": { "name": "gpt-oss-20b" } }
    }
  }
}`
      },
      {
        title: "Share it with your team",
        body: "Add the endpoint once in OpenWork Cloud as a custom provider, so nobody has to set it up by hand."
      }
    ],
    sources: [
      { label: "gpt-oss-20b model card", href: "https://huggingface.co/openai/gpt-oss-20b" },
      { label: "gpt-oss-20b with vLLM", href: "https://huggingface.co/openai/gpt-oss-20b?local-app=vllm" },
      { label: "OpenWork: add a custom LLM", href: "/docs/start-here/connect-your-stack/add-a-custom-llm" },
      { label: "OpenWork: share a provider", href: "/docs/cloud/share-with-your-team/custom-llm-provider" }
    ]
  }
];

export const openSourceClaudeFaq: FaqEntry[] = [
  {
    question: "What are the open-source alternatives to Claude?",
    answer:
      "For the model: open-weight models such as Llama 4, Qwen3.8, DeepSeek V4, Mistral Small 4, gpt-oss, Kimi K3, GLM-5.2, and Gemma 4. For the app: OpenWork, Open WebUI, LibreChat, Jan, and AnythingLLM. LM Studio is free but not open source."
  },
  {
    question: "Is Claude open source?",
    answer:
      "No. Anthropic does not publish Claude's model weights, and Claude Code's license reserves all rights. The Claude Agent SDK for Python and the Model Context Protocol are open source."
  },
  {
    question: "Is there a free Claude alternative?",
    answer:
      "Yes. Open-weight models cost nothing to run on your own hardware with Ollama, and OpenWork, Jan, Open WebUI, LibreChat, and AnythingLLM are free to download. Hosted APIs and Ollama's cloud models are billed by their providers."
  },
  {
    question: "Are open-weight models open source?",
    answer:
      "Not always. gpt-oss, Gemma 4, Qwen3.8-27B, and Mistral Small 4 use Apache 2.0, and DeepSeek V4, GLM-5.2, and GLM-5.3-Flash use MIT. Llama 4, Muse Spark Open, Kimi K3, and the larger Qwen and Mistral models use custom licences with conditions on attribution, revenue, or hosting."
  },
  {
    question: "Can I run a Claude alternative offline?",
    answer:
      "Yes. Download a model with Ollama, then use it from OpenWork, Jan, Open WebUI, or AnythingLLM. Once the model is downloaded, it needs no internet connection."
  },
  {
    question: "Can I keep using Claude in an open-source app?",
    answer:
      "Yes. OpenWork, LibreChat, Jan, and AnythingLLM can all use Anthropic's models with your own API key. In OpenWork you can switch any chat to an open model and back."
  }
];

export const relatedLinks = [
  { label: "OpenWork compared with Claude Cowork", href: "/alternatives/claude-cowork" },
  { label: "OpenWork compared with Claude Desktop", href: "/alternatives/claude-desktop" },
  { label: "Is Claude open source?", href: IS_CLAUDE_OPEN_SOURCE_PATH },
  { label: "OpenWork with Ollama and LM Studio", href: "/guides/ollama" },
  { label: "Run a self-hosted AI agent", href: "/guides/self-hosted-ai-agent" }
];

function absolute(href: string): string {
  return href.startsWith("http") ? href : `https://openworklabs.com${href}`;
}

function sourcesMarkdown(sources: CompareSource[]): string {
  return `Sources: ${sources.map((source) => `[${source.label}](${absolute(source.href)})`).join(", ")}`;
}

function sectionMarkdown(section: GuideSection): string {
  const steps = (section.steps ?? [])
    .map((step, index) => {
      const code = step.code ? `\n\n   \`\`\`\n${step.code.replace(/^/gm, "   ")}\n   \`\`\`` : "";
      return `${index + 1}. **${step.title}** — ${step.body}${code}`;
    })
    .join("\n");
  return [`## ${section.heading}`, ...(section.paragraphs ?? []), steps, section.sources ? sourcesMarkdown(section.sources) : ""]
    .filter(Boolean)
    .join("\n\n");
}

export const openSourceClaudeMarkdown = `# ${openSourceClaudeHeading}

> ${openSourceClaudeAnswer}

Checked ${checkedDate()}. Every fact about another product links to its source.

${isClaudeOpenSource.text} [${isClaudeOpenSource.link.label}](${absolute(isClaudeOpenSource.link.href)}). ${claudeForOpenSourceNote.text} [${claudeForOpenSourceNote.link.label}](${claudeForOpenSourceNote.link.href}).

## ${modelsHeading}

${modelsIntro}

| ${modelsTable.table?.columns.join(" | ")} |
|${modelsTable.table?.columns.map(() => "---").join("|")}|
${modelsTable.table?.rows.map((row) => `| ${row.join(" | ")} |`).join("\n")}

${openWeightModels
  .map(
    (model) => `### ${model.family} (${model.maker})

- Models: ${model.models}
- Licence: ${model.licence}${model.licenceNote ? `\n- Licence conditions: ${model.licenceNote}` : ""}
- Good at: ${model.goodAt}
- With Ollama: \`${model.ollama.command}\` — ${model.ollama.note}

${sourcesMarkdown(model.sources)}`
  )
  .join("\n\n")}

## ${appsHeading}

${appsIntro}

| App | Open source? | Licence | Type | What it is | Pick it if | Sources |
|---|---|---|---|---|---|---|
${claudeAppAlternatives
  .map(
    (app) =>
      `| ${app.name} | ${app.status} | ${app.licence} | ${app.kind} | ${app.summary} | ${app.fit} | ${app.sources.map((source) => `[${source.label}](${absolute(source.href)})`).join(", ")} |`
  )
  .join("\n")}

${runSections.map(sectionMarkdown).join("\n\n")}

## FAQ

${openSourceClaudeFaq.map((entry) => `### ${entry.question}\n${entry.answer}`).join("\n\n")}

## Next steps

- [Download OpenWork for free](https://openworklabs.com/download)
${relatedLinks.map((link) => `- [${link.label}](${absolute(link.href)})`).join("\n")}
`;
