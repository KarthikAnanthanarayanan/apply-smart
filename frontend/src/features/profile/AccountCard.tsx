import { useEffect, useRef } from "react";
import { cardHead, cardTitle } from "./cardStyles";
import { DeleteConfirm } from "./DeleteConfirm";

interface Props {
  email: string;
  confirmingDelete: boolean;
  deleting: boolean;
  askDelete: () => void;
  cancelDelete: () => void;
  doDelete: () => void;
  signOut: () => void;
}

export function AccountCard(props: Props) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (props.confirmingDelete) cancelRef.current?.focus();
  }, [props.confirmingDelete]);

  return (
    <section className="lp-pcard">
      <div style={cardHead}>
        <div style={{ minWidth: 0 }}>
          <h2 style={cardTitle}>Account</h2>
        </div>
      </div>
      <p style={{ margin: 0, fontSize: 15, color: "var(--slate)" }}>
        Signed in as <strong style={{ color: "var(--ink)" }}>{props.email}</strong>
      </p>
      {props.confirmingDelete ? (
        <DeleteConfirm deleting={props.deleting} cancelRef={cancelRef} cancel={props.cancelDelete} confirm={props.doDelete} />
      ) : (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <button type="button" className="lp-danger" onClick={props.askDelete}>
            Delete my account and start over
          </button>
          <button type="button" className="lp-textbtn" onClick={props.signOut}>
            Sign out
          </button>
        </div>
      )}
    </section>
  );
}
