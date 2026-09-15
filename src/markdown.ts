import MarkdownIt from "markdown-it";
import DOMPurify from "dompurify";

const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true });
markdown.validateLink = (url) => /^(https?:|mailto:)/i.test(url);
markdown.renderer.rules.image = (tokens, index) =>
  markdown.utils.escapeHtml(tokens[index]?.content || "");
markdown.renderer.rules.fence = (tokens, index) => {
  const token = tokens[index]!;
  const language = markdown.utils.escapeHtml(
    token.info.trim().split(/\s/)[0] || "代码",
  );
  return `<div class="code-block"><div class="code-header"><span>${language}</span><button type="button" data-copy-code="true">复制代码</button></div><pre><code>${markdown.utils.escapeHtml(token.content)}</code></pre></div>`;
};
export function renderMarkdown(text: string): string {
  return DOMPurify.sanitize(markdown.render(text), {
    FORBID_TAGS: ["img", "style", "iframe", "form", "input", "svg", "math"],
    ALLOWED_URI_REGEXP: /^(?:https?:|mailto:)/i,
    ADD_ATTR: ["data-copy-code"],
  });
}
