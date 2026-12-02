import { ApplyArrow } from "../../components/icons/ApplyArrow";

export function ApplyLink({ url, title, company }: { url: string; title: string; company: string | null }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="lp-apply"
      style={{ background: "var(--brand)", borderColor: "var(--brand)", color: "var(--surface)" }}
    >
      Apply{" "}
      <span className="lp-sr">
        to {title}
        {company ? ` at ${company}` : ""} (opens the employer’s site)
      </span>
      <ApplyArrow />
    </a>
  );
}
