import { useEffect } from "react";
import SiteFooter from "../components/SiteFooter";
import { Landing } from "../features/home/Landing";
import styles from "../features/home/Landing.module.css";

export default function Home() {
  useEffect(() => {
    if (window.location.hash === "#plans")
      document.getElementById("plans")?.scrollIntoView();
  }, []);
  return (
    <div className={styles.website}>
      <Landing />
      <footer>
        <SiteFooter />
      </footer>
    </div>
  );
}
