"use strict";

class SSEParser {
  constructor(onEvent) {
    this.onEvent = onEvent;
    this.buffer = "";
    this.data = [];
    this.event = "";
    this.eventSize = 0;
    this.started = false;
  }

  push(text, end = false) {
    // A single leading UTF-8 BOM is allowed by the SSE spec and must not
    // become part of the first field name.
    if (!this.started && text) {
      if (text[0] === "\uFEFF") text = text.slice(1);
      this.started = true;
    }
    this.buffer += text;
    if (this.buffer.length + this.eventSize > 2 * 1024 * 1024)
      throw new Error("流式事件过大");
    let index;
    while ((index = this.buffer.search(/[\r\n]/)) !== -1) {
      if (
        !end &&
        this.buffer[index] === "\r" &&
        index === this.buffer.length - 1 &&
        index > 0
      )
        break;
      const line = this.buffer.slice(0, index);
      const separator = this.buffer.slice(index, index + 2) === "\r\n" ? 2 : 1;
      this.buffer = this.buffer.slice(index + separator);
      this.line(line);
    }
    if (end) {
      if (this.buffer) this.line(this.buffer);
      this.buffer = "";
      this.line("");
    }
  }

  line(line) {
    if (line === "") {
      if (this.data.length)
        this.onEvent({ event: this.event, data: this.data.join("\n") });
      this.data = [];
      this.event = "";
      this.eventSize = 0;
      return;
    }
    if (line.startsWith(":")) return;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") {
      this.data.push(value);
      this.eventSize += value.length;
    }
    if (field === "event") this.event = value;
  }
}

module.exports = { SSEParser };
