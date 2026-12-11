export type View = "jobs" | "how" | "profile" | "privacy";

export function viewFromHash(hash: string): View {
  const name = hash.replace(/^#/, "");
  return ["how", "profile", "privacy"].includes(name) ? (name as View) : "jobs";
}
