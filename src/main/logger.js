'use strict';

const { EventEmitter } = require('events');

class Logger extends EventEmitter {
  constructor(limit = 400) {
    super();
    this.limit = limit;
    this.seq = 0;
    this.entries = [];
  }

  add(level, message, detail = '') {
    const entry = {
      id: ++this.seq,
      ts: Date.now(),
      level,
      message: String(message == null ? '' : message),
      detail: detail ? String(detail).slice(0, 4000) : ''
    };
    this.entries.push(entry);
    if (this.entries.length > this.limit) {
      this.entries.splice(0, this.entries.length - this.limit);
    }
    this.emit('entry', entry);
    return entry;
  }

  info(message, detail) { return this.add('info', message, detail); }
  success(message, detail) { return this.add('success', message, detail); }
  warn(message, detail) { return this.add('warn', message, detail); }
  error(message, detail) { return this.add('error', message, detail); }
  debug(message, detail) { return this.add('debug', message, detail); }

  list() {
    return this.entries.slice();
  }

  clear() {
    this.entries = [];
  }
}

module.exports = { Logger };
