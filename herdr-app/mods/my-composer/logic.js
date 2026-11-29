// What the composer decides, with no Herdr calls: tested by herdr-app/test/my-composer.test.mjs.

// Enter puts a new line into the box, before or after the box reports the submit. `before` is the
// text just before the key: when `now` is `before` with one span turned into "\n", the message is
// `before`. Anything else is the message as it is.
export function withoutEnter(now, before) {
  if (typeof before !== "string" || now === before) return now;
  let head = 0;
  while (head < now.length && head < before.length && now[head] === before[head]) head++;
  let tail = 0;
  while (
    tail < now.length - head && tail < before.length - head &&
    now[now.length - 1 - tail] === before[before.length - 1 - tail]
  ) tail++;
  return now.slice(head, now.length - tail) === "\n" ? before : now;
}

// Where Enter put its new line: the index in `before` (the text just before the key) at which
// `now` has a "\n" instead of a span of it, or -1 when `now` is not `before` plus Enter.
export function enterAt(now, before) {
  if (typeof before !== "string" || now === before) return -1;
  let head = 0;
  while (head < now.length && head < before.length && now[head] === before[head]) head++;
  let tail = 0;
  while (
    tail < now.length - head && tail < before.length - head &&
    now[now.length - 1 - tail] === before[before.length - 1 - tail]
  ) tail++;
  return now.slice(head, now.length - tail) === "\n" ? head : -1;
}

// The message to send when Enter is reported. `typed` holds the last two texts the box reported.
export function messageOnEnter(now, typed) {
  return withoutEnter(now, now === typed[1] ? typed[0] : typed[1]).replace(/\s+$/, "");
}

// hc answers a failure as {"error":{kind,message,hint}} on either stream; null when it went out.
export function hcError(result) {
  for (const stream of [result.stdout, result.stderr]) {
    try {
      const error = JSON.parse(stream)?.error;
      if (error) return { kind: error.kind ?? "", message: error.message ?? String(error) };
    } catch {
      // Not JSON: the plain text below says what happened.
    }
  }
  if (result.code === 0) return null;
  return { kind: "", message: (result.stderr || result.stdout || `exit code ${result.code}`).trim() };
}

export function sendErrorText(error) {
  if (/blocked/i.test(`${error.kind} ${error.message}`)) {
    return "Not sent: the agent waits on a dialog. Answer it in the terminal (Esc), then send again.";
  }
  return `Not sent: ${error.message}`;
}

// A message that failed comes back in front of whatever was typed since.
export function mergeDraft(failed, typedSince) {
  if (!typedSince) return failed;
  return failed ? `${failed}\n${typedSince}` : typedSince;
}

export function duration(ms) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export function lineCount(text) {
  return text.split("\n").length;
}

// How many characters fit on one row of a box `width` px wide, in a monospace font of `size` px.
// A little low on purpose: the box makes room one character early rather than one late.
export function columnsIn(width, size) {
  return Math.max(20, Math.floor((width - 24) / (size * 0.62)));
}

// The one-row box no longer shows the whole text: it has a new line, or wraps.
export function needsRoom(text, columns) {
  return text.includes("\n") || text.length > columns;
}
