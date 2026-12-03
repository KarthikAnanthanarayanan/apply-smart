import { ApplyArrow } from "../../components/icons/ApplyArrow";

interface Props {
  url: string;
  title: string;
  company: string | null;
  onOpen?: () => void; // runs as the employer's page opens, which the click still does
}

export function ApplyLink({ url, title, company, onOpen }: Props) {
  return (
    <a
      href={url}
      onClick={onOpen}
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
