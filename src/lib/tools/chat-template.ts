// Chat templates: the exact string a model actually sees.
//
// A chat API takes a list of messages and a model takes a string. The template
// in between is where three specific things go wrong, and all three produce
// output that is merely worse rather than an error:
//
//   1. **Double BOS.** Most templates emit the beginning-of-sequence token
//      themselves, `<s>` for Llama 2 and Mistral, `<|begin_of_text|>` for
//      Llama 3. If you then tokenize with `add_special_tokens=True`, which is
//      the default nearly everywhere, you get two. The model has never seen two
//      in training and the output degrades in a way that looks like a bad
//      prompt.
//   2. **Not every model has a system role.** Mistral's v1 and v3 templates and
//      Gemma's have none at all. A system message is either dropped silently or
//      has to be folded into the first user turn, and which of those happens is
//      a property of the library you used rather than of the model.
//   3. **Gemma's assistant is called `model`.** A message with role
//      `assistant` does not match the template, and the failure is a template
//      error or a silently skipped turn depending on the renderer.
//
// The generation prompt is the fourth: without the trailing header the model
// continues the user's turn instead of answering it.

import type { AnalysisResult, Finding, Severity, Lens } from "./findings";
import { parseParams } from "./redis-capacity";
import type { SpecSection } from "./spec-form";

const f = (
  id: string, severity: Severity, lens: Lens, title: string,
  resource: string, detail: string, fix: string, evidence?: string,
): Finding => ({ id, severity, lens, title, resource, detail, fix, evidence });

export interface TemplateFacts {
  id: string;
  label: string;
  /** Token the template itself emits at the start, if any. */
  bos?: string;
  /** Whether the format has a real system role. */
  systemRole: boolean;
  /** What the model's own turns are called. */
  assistantRole: string;
  note?: string;
}

export const TEMPLATES: TemplateFacts[] = [
  {
    id: "chatml", label: "ChatML (Qwen, and many fine-tunes)",
    systemRole: true, assistantRole: "assistant",
    note: "No BOS in the template itself, so the tokenizer's own is the only one.",
  },
  {
    id: "llama3", label: "Llama 3 and 3.1", bos: "<|begin_of_text|>",
    systemRole: true, assistantRole: "assistant",
    note: "The template emits <|begin_of_text|>, so tokenizing with add_special_tokens=True doubles it.",
  },
  {
    id: "llama2", label: "Llama 2", bos: "<s>",
    systemRole: true, assistantRole: "assistant",
    note: "The system prompt lives INSIDE the first [INST] block between <<SYS>> markers, not in a turn of its own.",
  },
  {
    id: "mistral", label: "Mistral v1 and v3", bos: "<s>",
    systemRole: false, assistantRole: "assistant",
    note: "No system role at all. A system message has to be folded into the first user turn.",
  },
  {
    id: "gemma", label: "Gemma and Gemma 2", bos: "<bos>",
    systemRole: false, assistantRole: "model",
    note: "No system role, and the model's turns are called model rather than assistant.",
  },
];

export const findTemplate = (id: string): TemplateFacts =>
  TEMPLATES.find((t) => t.id === id) ?? TEMPLATES[0];

export interface ChatMessage { role: string; content: string }

/**
 * Parse the pasted conversation.
 *
 * Two shapes accepted, because both are what people have: the JSON messages
 * array from an API call, and a plain `role: content` transcript.
 */
export const parseMessages = (input: string): { messages: ChatMessage[]; from: "json" | "text" } => {
  const trimmed = input.trim();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const arr = Array.isArray(parsed)
        ? parsed
        : (parsed as { messages?: unknown }).messages;
      if (Array.isArray(arr)) {
        return {
          from: "json",
          messages: arr
            .filter((m): m is Record<string, unknown> => m !== null && typeof m === "object")
            .map((m) => ({
              role: String(m.role ?? "user").toLowerCase(),
              content: typeof m.content === "string"
                ? m.content
                // The content-parts array form, which is what a multimodal
                // message looks like. Text parts only; anything else is noted.
                : Array.isArray(m.content)
                  ? m.content.filter((c) => c !== null && typeof c === "object" && (c as { type?: string }).type === "text")
                    .map((c) => String((c as { text?: unknown }).text ?? "")).join("")
                  : String(m.content ?? ""),
            })),
        };
      }
    } catch { /* fall through to the text form */ }
  }

  const messages: ChatMessage[] = [];
  for (const line of input.split(/\r?\n/)) {
    const m = /^\s*(system|user|assistant|model|tool)\s*:\s?(.*)$/i.exec(line);
    if (m !== null) {
      messages.push({ role: m[1].toLowerCase(), content: m[2] });
      continue;
    }
    if (messages.length > 0 && line.trim() !== "") {
      messages[messages.length - 1].content += "\n" + line;
    }
  }
  return { messages, from: "text" };
};

/** Render the messages into the exact prompt string for a template. */
export const render = (
  template: TemplateFacts,
  messages: ChatMessage[],
  addGenerationPrompt: boolean,
): string => {
  const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
  const turns = messages.filter((m) => m.role !== "system");

  switch (template.id) {
    case "chatml": {
      const parts: string[] = [];
      if (system !== "") parts.push(`<|im_start|>system\n${system}<|im_end|>\n`);
      for (const m of turns) parts.push(`<|im_start|>${m.role}\n${m.content}<|im_end|>\n`);
      if (addGenerationPrompt) parts.push("<|im_start|>assistant\n");
      return parts.join("");
    }
    case "llama3": {
      const parts: string[] = ["<|begin_of_text|>"];
      if (system !== "") parts.push(`<|start_header_id|>system<|end_header_id|>\n\n${system}<|eot_id|>`);
      for (const m of turns) parts.push(`<|start_header_id|>${m.role}<|end_header_id|>\n\n${m.content}<|eot_id|>`);
      if (addGenerationPrompt) parts.push("<|start_header_id|>assistant<|end_header_id|>\n\n");
      return parts.join("");
    }
    case "llama2": {
      const parts: string[] = [];
      let first = true;
      for (let i = 0; i < turns.length; i += 1) {
        const m = turns[i];
        if (m.role === "user") {
          const body = first && system !== ""
            ? `<<SYS>>\n${system}\n<</SYS>>\n\n${m.content}`
            : m.content;
          parts.push(`<s>[INST] ${body} [/INST]`);
          first = false;
        } else {
          parts.push(` ${m.content} </s>`);
        }
      }
      if (addGenerationPrompt && turns[turns.length - 1]?.role === "user") return parts.join("");
      return parts.join("");
    }
    case "mistral": {
      const parts: string[] = ["<s>"];
      let first = true;
      for (const m of turns) {
        if (m.role === "user") {
          // No system role, so it is folded into the first user turn. That is
          // what the reference template does and it is why the system prompt
          // sometimes appears to be ignored.
          const body = first && system !== "" ? `${system}\n\n${m.content}` : m.content;
          parts.push(`[INST] ${body} [/INST]`);
          first = false;
        } else {
          parts.push(`${m.content}</s>`);
        }
      }
      return parts.join("");
    }
    case "gemma": {
      const parts: string[] = ["<bos>"];
      let first = true;
      for (const m of turns) {
        const role = m.role === "assistant" || m.role === "model" ? "model" : "user";
        const body = first && role === "user" && system !== "" ? `${system}\n\n${m.content}` : m.content;
        parts.push(`<start_of_turn>${role}\n${body}<end_of_turn>\n`);
        if (role === "user") first = false;
      }
      if (addGenerationPrompt) parts.push("<start_of_turn>model\n");
      return parts.join("");
    }
    default:
      return "";
  }
};

const str = (p: Map<string, string>, k: string, d: string): string => (p.get(k) ?? d).trim();
const yes = (p: Map<string, string>, k: string, d: boolean): boolean => {
  const v = (p.get(k) ?? "").trim().toLowerCase();
  return v === "" ? d : /^(yes|true|1)$/.test(v);
};

export function renderChatTemplate(input: string): AnalysisResult {
  if (input.trim() === "") {
    return { verdict: { ok: false, title: "Nothing to render", detail: "Paste a messages array or a role: content transcript." }, findings: [] };
  }

  // The conversation is MULTI-LINE and parseParams is line-based, so it cannot
  // come back as an ordinary parameter: only its first line would survive and
  // every rule about turn order would silently see a one-message conversation.
  // Everything from the `messages:` marker to the end of the input is the body,
  // and the lines before it are the options. The jq tester splits its filter
  // from its document the same way and for the same reason.
  const lines = input.split(/\r?\n/);
  const markerAt = lines.findIndex((l) => /^\s*messages:/i.test(l));
  const optionText = markerAt === -1 ? input : lines.slice(0, markerAt).join("\n");
  const conversation = markerAt === -1
    ? ""
    : [lines[markerAt].replace(/^\s*messages:\s?/i, ""), ...lines.slice(markerAt + 1)]
      .join("\n").trim();

  const p = parseParams(optionText);
  const template = findTemplate(str(p, "template", "chatml"));
  const addGeneration = yes(p, "generation-prompt", true);
  const tokenizerAddsBos = yes(p, "tokenizer-adds-bos", true);

  const { messages, from } = parseMessages(conversation);
  if (messages.length === 0) {
    return {
      verdict: {
        ok: false,
        title: "No messages found",
        detail: 'Use a JSON array like [{"role":"user","content":"hi"}], or lines of the form user: hi',
      },
      findings: [],
    };
  }

  const findings: Finding[] = [];
  const systemMessages = messages.filter((m) => m.role === "system");
  const turns = messages.filter((m) => m.role !== "system");
  const output = render(template, messages, addGeneration);

  // 1. Double BOS.
  if (template.bos !== undefined && tokenizerAddsBos) {
    findings.push(f(
      "CHAT-DOUBLE-BOS", "high", "reliability",
      `The template emits ${template.bos} and the tokenizer adds one too, so the model sees two`,
      template.bos,
      "The model never saw two beginning-of-sequence tokens in training. The result is not an error, it is output that is subtly worse, which makes this one of the hardest prompt bugs to attribute: the same messages through a different library work fine.",
      "Tokenize the rendered string with add_special_tokens=False. Every chat template that emits its own BOS expects that, and most library defaults do the opposite.",
      `${template.bos} appears in the template AND would be added again`,
    ));
  }

  // 2. A system message on a format that has no system role.
  if (systemMessages.length > 0 && !template.systemRole) {
    findings.push(f(
      "CHAT-NO-SYSTEM-ROLE", "high", "validity",
      `${template.label} has no system role, so the system message was folded into the first user turn`,
      "system",
      "That is what the reference template does. Some libraries drop it instead, and some raise. Which one you get is a property of the renderer rather than of the model, so a system prompt that works in one stack silently disappears in another.",
      "Put the instruction at the top of the first user message yourself, so the behaviour is the same everywhere.",
      `${systemMessages.length} system message${systemMessages.length === 1 ? "" : "s"} merged`,
    ));
  }

  // 3. Gemma's role naming.
  if (template.assistantRole !== "assistant" && messages.some((m) => m.role === "assistant")) {
    findings.push(f(
      "CHAT-ROLE-NAME", "high", "validity",
      `${template.label} calls the model's turns "${template.assistantRole}", not "assistant"`,
      "role",
      "A message with role assistant does not match the template. Depending on the renderer that is a template error or a silently skipped turn, and a skipped turn means the model loses its own previous answer from the conversation.",
      `Rename those messages to role "${template.assistantRole}". They have been rendered as ${template.assistantRole} above so the output is what the model would actually see.`,
    ));
  }

  // 4. The generation prompt.
  if (!addGeneration) {
    findings.push(f(
      "CHAT-NO-GENERATION-PROMPT", "high", "reliability",
      "No generation prompt, so the model continues the last turn rather than answering it",
      "generation prompt",
      "The trailing header is what tells the model it is its turn. Without it, generation continues whatever the last message was, which usually reads as the model impersonating the user or repeating the question.",
      "Set add_generation_prompt=True, which is what apply_chat_template does when you ask it to.",
    ));
  }

  // 5. Alternation.
  let previous = "";
  for (const m of turns) {
    const normalised = m.role === "model" ? "assistant" : m.role;
    if (normalised === previous && normalised !== "tool") {
      findings.push(f(
        "CHAT-CONSECUTIVE-ROLES", "medium", "validity",
        `Two ${normalised} turns in a row`,
        normalised,
        "Most chat templates assume strict alternation, and several raise on a repeated role rather than merging. Where they do not raise, the model sees two turns from the same speaker, which it did not see in training.",
        "Merge consecutive messages of the same role into one, with a blank line between them.",
      ));
      break;
    }
    previous = normalised;
  }

  if (turns.length > 0 && turns[0].role === "assistant") {
    findings.push(f(
      "CHAT-STARTS-WITH-ASSISTANT", "medium", "validity",
      "The conversation starts with an assistant turn",
      "role",
      "Templates that fold the system prompt into the first user message have nowhere to put it when there is no user message first, and templates that alternate strictly reject this outright.",
      "Start with a user turn, or a system turn on a format that has one.",
    ));
  }

  if (from === "json" && messages.some((m) => m.content === "")) {
    findings.push(f(
      "CHAT-EMPTY-CONTENT", "medium", "validity",
      "At least one message has empty content after parsing",
      "content",
      "A content array holding only non-text parts, an image or a tool result, renders as nothing here. The model still receives those parts through its own channel, so the rendered string is not the whole prompt for a multimodal request.",
      "For a text-only comparison this is fine. For a multimodal request, remember that this page only shows the text.",
    ));
  }

  if (template.note !== undefined) {
    findings.push(f(
      "CHAT-TEMPLATE-NOTE", "info", "validity",
      `About ${template.label}`, template.id, template.note,
      "Context for the rendered output above.",
    ));
  }

  // The rendered string with the invisible parts made visible, because the
  // whitespace is exactly what people get wrong.
  const visible = output
    .replace(/\n/g, "\\n\n")
    .replace(/\t/g, "\\t");

  const panel = [
    `Template        ${template.label}`,
    `Messages        ${messages.length}  (${systemMessages.length} system, ${turns.length} turns)`,
    `Read as         ${from === "json" ? "a JSON messages array" : "a role: content transcript"}`,
    `Characters      ${output.length}`,
    "",
    "Rendered prompt, with newlines shown:",
    "",
    visible,
  ];

  return {
    verdict: {
      ok: true,
      title: `${output.length} characters for ${template.label}`,
      detail: template.bos !== undefined && tokenizerAddsBos
        ? `The template emits ${template.bos} itself. Tokenize with add_special_tokens=False.`
        : "Compare this against what your stack actually sends before blaming the prompt.",
    },
    findings,
    formatted: output,
    formattedLabel: "Rendered prompt",
  };
}

export const CHAT_TEMPLATE_SECTIONS: SpecSection[] = [
  {
    legend: "Format",
    fields: [
      {
        name: "template", label: "Chat template", type: "select", value: "chatml",
        options: TEMPLATES.map((t) => ({ value: t.id, label: t.label })),
      },
      {
        name: "generation-prompt", label: "Add the generation prompt", type: "checkbox", checked: true,
        hint: "The trailing header that tells the model it is its turn. Without it the model continues the last message.",
      },
      {
        name: "tokenizer-adds-bos", label: "Tokenizer adds special tokens", type: "checkbox", checked: true,
        hint: "add_special_tokens defaults to True nearly everywhere, and most templates emit their own BOS, which is how you get two.",
      },
    ],
  },
  {
    legend: "The conversation",
    hint: 'A JSON messages array, or lines of the form "user: hello". Both are accepted.',
    fields: [
      {
        name: "messages", label: "Messages", type: "textarea",
        value: 'system: You are a terse assistant.\nuser: What is a chat template?\nassistant: A string format the model was trained on.\nuser: Why does it matter?',
      },
    ],
  },
];
