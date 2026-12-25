import MarkdownIt from "markdown-it";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdownLanguage from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

const languages = {
  bash,
  css,
  diff,
  go,
  java,
  javascript,
  json,
  markdown: markdownLanguage,
  python,
  rust,
  sql,
  typescript,
  xml,
  yaml,
};
for (const [name, language] of Object.entries(languages)) {
  hljs.registerLanguage(name, language);
}
const aliases: Record<string, string> = {
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "typescript",
  py: "python",
  html: "xml",
  vue: "xml",
  svg: "xml",
  md: "markdown",
  yml: "yaml",
  rs: "rust",
  golang: "go",
  patch: "diff",
};

const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true });
markdown.validateLink = (url) => /^(https?:|mailto:)/i.test(url);
markdown.renderer.rules.image = (tokens, index) =>
  markdown.utils.escapeHtml(tokens[index]?.content || "");
markdown.renderer.rules.fence = (tokens, index) => {
  const token = tokens[index]!;
  const raw = token.info.trim().split(/\s/)[0] || "";
  const language = markdown.utils.escapeHtml(raw || "代码");
  const key = raw.toLowerCase();
  const name = aliases[key] || (hljs.getLanguage(key) ? key : "");
  let code = markdown.utils.escapeHtml(token.content);
  if (name) {
    try {
      code = hljs.highlight(token.content, {
        language: name,
        ignoreIllegals: true,
      }).value;
    } catch {
      code = markdown.utils.escapeHtml(token.content);
    }
  }
  return `<div class="code-block"><div class="code-header"><span>${language}</span><button type="button" data-copy-code="true" aria-label="复制代码"><span class="copy-idle">复制</span><span class="copy-done">已复制</span></button></div><pre><code class="hljs">${code}</code></pre></div>`;
};
export function renderMarkdown(text: string): string {
  return DOMPurify.sanitize(markdown.render(text), {
    FORBID_TAGS: ["img", "style", "iframe", "form", "input", "svg", "math"],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:)/i,
    ADD_ATTR: ["data-copy-code"],
  });
}
