export const RESUME_ACCEPT =
  ".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export function fileProblem(file: { name: string; size: number }): string | null {
  if (!/\.(pdf|doc|docx)$/i.test(file.name)) return "That file isn’t a PDF or Word document.";
  if (file.size > (10 * 1024 * 1024)) return "That file is over 10 MB. Try a smaller PDF.";
  return null;
}
