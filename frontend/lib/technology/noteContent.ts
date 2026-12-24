export function plainTextNoteToHtml(value: string) {
  const paragraphs = value.split(/\n{2,}/).filter(Boolean);
  return paragraphs.length
    ? paragraphs.map((paragraph) => `<p>${paragraph
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;")
      .replace(/\n/g, "<br>")}</p>`).join("")
    : "<p></p>";
}
