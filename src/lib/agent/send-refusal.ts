/** Drop a limit on retries or duplicates. What remains is checked for a real send ban. */
export function stripRetryLimits(text: string) {
  return String(text || "").replace(/\b(?:do not|don't|never)\s+(?:retry|resend|repeat|recreate)\b[^.]{0,80}/gi, " ");
}

/**
 * True only when this message forbids sending.
 * “Do not retry an uncertain send” limits a repeat. It does not forbid the one send already approved.
 */
export function explicitSendRefusal(userText: string) {
  const text = stripRetryLimits(userText);
  if (/\b(?:do not|don't|never)\s+send\b/i.test(text)) return true;
  if (/\bnot\s+send\b/i.test(text)) return true;
  if (/\bwithout\s+sending\b/i.test(text)) return true;
  if (/\b(?:do not|don't|never)\s+(?:e-?mail|email)\b/i.test(text)) return true;
  if (/\b(?:do not|don't|never)\b[^.]{0,120},\s*send\b/i.test(text)) return true;
  if (/\b(?:do not|don't|never)\b[^.]{0,80}\bor\s+send\b/i.test(text)) return true;
  return false;
}
