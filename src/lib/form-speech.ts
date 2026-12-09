export const FORM_WEB_ASK = "I could not find this form in Useful Links. Would you like me to search online?";
export const FORM_SPEAK_MISS = "I could not find the form in Useful Links. Do you want me to search the web?";
export const FORM_SPEAK_FOUND = "Here is the form I found. Click on the link to download it. Do you want me to save it in a client file in Dropbox?";

/** The only lines spoken for a form lookup. The link stays on screen. No Node or provider imports. */
export function formSpeechLine(reply: string) {
  const text = String(reply || "");
  if (/Form file:\s*https:\/\//i.test(text)) return FORM_SPEAK_FOUND;
  if (/not sure which form|which of these is it/i.test(text)) return "I found more than one form. They are on the screen. Which one do you want?";
  if (/Saved Useful Link:/i.test(text) && /does not list the requested form/i.test(text)) return "The saved page opened, but it does not list that form. Do you want me to search online?";
  const asking = text.includes(FORM_WEB_ASK) || (/\bForm requested:/i.test(text) && /\b(?:search online|search the web|have not searched|should i search|search official)\b/i.test(text));
  return asking ? FORM_SPEAK_MISS : "";
}
