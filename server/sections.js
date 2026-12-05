// The article text streams in as one piece with a marker line before each section:
//
//   [SUMMARY]
//   ...
//   [HOW_IT_WAS_CREATED]
//   ...
//
// SectionStream splits it as it arrives, so each section's text can be passed on straight
// away. Text that might be the start of a marker is held back until it's clear either way.

export const SECTIONS = [
  { key: 'summary', marker: 'SUMMARY', heading: 'Summary' },
  { key: 'how_it_was_created', marker: 'HOW_IT_WAS_CREATED', heading: 'How it was created' },
  { key: 'how_it_spread', marker: 'HOW_IT_SPREAD', heading: 'How it spread' },
  { key: 'what_it_means', marker: 'WHAT_IT_MEANS', heading: 'What it means' },
  { key: 'notable_examples', marker: 'NOTABLE_EXAMPLES', heading: 'Notable examples', list: true },
  { key: 'where_it_is_now', marker: 'WHERE_IT_IS_NOW', heading: 'Where it is now' },
];

const BY_MARKER = new Map(SECTIONS.map((s) => [s.marker, s.key]));
const LONGEST = Math.max(...SECTIONS.map((s) => s.marker.length)) + 2;
// A marker on its own line, allowing stray markdown like "## [SUMMARY]" or "**[SUMMARY]**".
const MARKER = /(^|\n)[ \t#*]*\[([A-Z_]+)\][ \t*]*(?:\n|$)/;

export class SectionStream {
  constructor(onText) {
    this.onText = onText; // (key, text)
    this.key = null;
    this.pending = '';
    this.text = Object.fromEntries(SECTIONS.map((s) => [s.key, '']));
  }

  write(key, text) {
    if (!key || !text) return;
    this.text[key] += text;
    this.onText(key, text);
  }

  push(chunk) {
    this.pending += chunk;
    for (;;) {
      const match = MARKER.exec(this.pending);
      // A marker at the very end might still be followed by more of the same line.
      if (match && match.index + match[0].length === this.pending.length && !match[0].endsWith('\n')) break;
      if (!match) break;
      const key = BY_MARKER.get(match[2]);
      const before = this.pending.slice(0, match.index);
      if (!key) {
        // Not one of ours: keep it as text.
        this.write(this.key, before + match[0]);
        this.pending = this.pending.slice(match.index + match[0].length);
        continue;
      }
      this.write(this.key, before);
      this.key = key;
      this.pending = this.pending.slice(match.index + match[0].length);
    }
    this.flushSafe();
  }

  // Passes on everything except a last line that could still turn into a marker.
  flushSafe() {
    const lastNewline = this.pending.lastIndexOf('\n');
    const tail = this.pending.slice(lastNewline + 1);
    const couldBeMarker = tail.length <= LONGEST + 6 && /^[ \t#*]*(\[[A-Z_]*\]?[ \t*]*)?$/.test(tail);
    if (!couldBeMarker) {
      this.write(this.key, this.pending);
      this.pending = '';
    } else if (lastNewline > 0) {
      this.write(this.key, this.pending.slice(0, lastNewline));
      this.pending = this.pending.slice(lastNewline);
    }
  }

  end() {
    const match = MARKER.exec(this.pending);
    if (match && BY_MARKER.has(match[2])) {
      this.write(this.key, this.pending.slice(0, match.index));
      this.key = BY_MARKER.get(match[2]);
      this.pending = this.pending.slice(match.index + match[0].length);
    }
    this.write(this.key, this.pending);
    this.pending = '';
    return this.text;
  }
}

// Notable examples arrive as "- item" lines.
export function listItems(text) {
  return String(text || '')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
    .filter(Boolean);
}
