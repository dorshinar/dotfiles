// Where the keyboard goes by itself, with no Herdr calls: tested by
// herdr-app/test/my-composer.test.mjs.
//
// For a Claude Code pane the box is where the person types, so it takes the keyboard when they
// arrive at the pane, and gives it to the terminal only while Claude waits on a dialog (whose
// keys are the terminal's). A person who sends it to the terminal themselves (Esc, the key, a
// click there) keeps it there until they leave the pane and come back.

// What a pane's copy remembers between looks.
export const START = {
  stay: false, // the person put the keyboard in the terminal: it is not taken back
  lent: false, // the terminal has it only for a dialog: it comes back when the dialog is answered
  blocked: false,
  claude: false,
};

// `now`: { mine: the person is in this pane, arriving: and was not at the last look,
//          claude, blocked: Claude waits on a dialog, hasFocus: the box has the keyboard,
//          empty: nothing is typed or attached }.
// Answers the state to remember and what to do: "take" (the box takes the keyboard), "give"
// (the terminal gets it), or null.
export function nextKeyboard(was, now) {
  const next = { ...was, blocked: now.blocked, claude: now.claude };
  if (!now.mine) return { state: next, action: null };
  if (now.arriving) {
    next.stay = false;
    next.lent = false;
  }
  if (!now.claude) return { state: next, action: null };
  if (now.blocked) {
    if (now.hasFocus) {
      // The dialog opened under an empty box: its keys are wanted. A box being typed in is left alone.
      if (!was.blocked && now.empty) return { state: { ...next, lent: true }, action: "give" };
      return { state: next, action: null };
    }
    if (now.arriving) next.lent = true; // came to a pane that waits: the dialog first, then the box
    return { state: next, action: null };
  }
  // Arrived; or the dialog the keyboard was lent for is answered; or Claude just started here.
  const take = now.arriving || was.lent || (!was.claude && !next.stay);
  next.lent = false;
  return { state: next, action: take && !now.hasFocus ? "take" : null };
}

// The person sent the keyboard to the terminal (Esc, the key): during a dialog that is to
// answer it, and the box gets the keyboard back after; otherwise it stays in the terminal.
export function sentToTerminal(was, blocked) {
  return blocked ? { ...was, lent: true } : { ...was, stay: true, lent: false };
}

// The person put the keyboard in the box themselves.
export function cameToBox(was) {
  return { ...was, stay: false, lent: false };
}
