import { parentCardHtml } from "@/lib/chat-previews";

/** The card the signed-in chat shows. The picture is in this document, inside the white card. */
export function ChatCardSheet({ html, image }: { html?: string; image?: string }) {
  const sheet = parentCardHtml(html, image);
  if (!sheet) return null;
  return (
    <div
      className="ua-card-sheet mt-3 overflow-hidden rounded-lg border bg-white"
      data-card-sheet="yes"
      style={{ borderColor: "#e1e8ef" }}
      dangerouslySetInnerHTML={{ __html: sheet }}
    />
  );
}
