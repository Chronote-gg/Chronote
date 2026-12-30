import styles from "./PortalLoading.module.css";

type Region = "page" | "meetings" | "composer" | "conversation";

const labels = {
  page: "Loading workspace",
  meetings: "Loading meetings",
  composer: "Loading Ask",
  conversation: "Loading conversation",
};

export function PortalLoading({
  region = "page",
  label = labels[region],
}: {
  region?: Region;
  label?: string;
}) {
  const page = region === "page";
  return (
    <div role="status" aria-label={label} className={styles[region]}>
      <div aria-hidden="true" className={styles.blocks}>
        {page && <span className={styles.heading} />}
        {(page || region === "meetings") &&
          [0, 1, 2].map((row) => (
            <div key={row} className={styles.row}>
              <span />
              <span />
              <span />
            </div>
          ))}
        {region === "conversation" && (
          <>
            <span className={styles.question} />
            <span />
            <span />
            <span className={styles.short} />
          </>
        )}
        {(page || region === "composer") && <span className={styles.input} />}
      </div>
    </div>
  );
}
