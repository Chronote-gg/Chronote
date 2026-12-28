import { useComputedColorScheme, useMantineColorScheme } from "@mantine/core";
import { Button } from "@bitrate-labs/design-system/ui/button";
import {
  IconArrowDown,
  IconArrowUpRight,
  IconMoon,
  IconSun,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import AddToDiscordButton from "../../components/AddToDiscordButton";
import { useAuth } from "../../contexts/AuthContext";
import { resetAnalyticsIdentity } from "../../services/analytics";
import { DiscordNotes, RecentExamples, SampleDialog } from "./SampleNotes";
import { SampleQuestion } from "./SampleQuestion";
import type { SampleMeeting } from "./sampleMeetings";
import styles from "./Landing.module.css";

function Header() {
  const { state, loginUrl, logoutUrl, user } = useAuth();
  const { toggleColorScheme } = useMantineColorScheme();
  const dark = useComputedColorScheme("dark") === "dark";
  const signedIn = state === "authenticated";
  const cta = (
    <>
      Open portal <IconArrowUpRight size={17} />
    </>
  );
  return (
    <header className={styles.header}>
      <a
        className={styles.brand}
        href="#home"
        aria-label="Chronote homepage"
        data-testid="site-logo"
      >
        <img
          src="/meeting_notes_original_logo.png"
          width={40}
          height={40}
          alt=""
        />
        Chronote
      </a>
      <nav aria-label="Main">
        {signedIn && user?.isSuperAdmin && (
          <Link
            className={styles.secondary}
            to="/admin"
            data-testid="admin-cta"
          >
            Admin
          </Link>
        )}
        {signedIn && (
          <a
            href={logoutUrl}
            className={styles.secondary}
            onClick={resetAnalyticsIdentity}
            data-testid="logout-cta"
          >
            Sign out
          </a>
        )}
        <Button
          size="icon"
          variant="ghost"
          className={styles.theme}
          aria-label="Toggle color scheme"
          data-testid="theme-toggle"
          onClick={() => toggleColorScheme()}
        >
          {dark ? <IconSun size={18} /> : <IconMoon size={18} />}
        </Button>
        <a href="#plans" className={styles.plans}>
          Plans
        </a>
        {signedIn ? (
          <Link data-testid="portal-cta" to="/portal" className={styles.portal}>
            {cta}
          </Link>
        ) : (
          <a data-testid="portal-cta" href={loginUrl} className={styles.portal}>
            {cta}
          </a>
        )}
      </nav>
    </header>
  );
}

export function Landing() {
  const [meeting, setMeeting] = useState<SampleMeeting | "all" | null>(null);
  const anchor = useRef<HTMLElement>(null);
  const dark = useComputedColorScheme("dark") === "dark";
  function seeNotes() {
    anchor.current?.focus({ preventScroll: true });
    anchor.current?.scrollIntoView({
      block: "center",
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  }
  return (
    <div
      id="home"
      data-brand="chronote"
      className={styles.landing + (dark ? " dark" : "")}
    >
      <Header />
      <main data-testid="home-hero" className={styles.lead}>
        <div className={styles.pitch}>
          <h1>
            Meeting notes
            <br />
            for Discord.
          </h1>
          <div className={styles.actions}>
            <AddToDiscordButton
              className={styles.join}
              location="hero"
              testId="home-cta-discord"
            />
            <Button
              variant="link"
              className={styles.seeNotes}
              data-view-notes=""
              aria-controls="discord-notes"
              onMouseDown={(e) => e.preventDefault()}
              onClick={seeNotes}
            >
              See notes <IconArrowDown size={15} />
            </Button>
          </div>
        </div>
        <div
          className={styles.examples}
          role="region"
          aria-label="Explore sample meetings"
        >
          <RecentExamples open={setMeeting} />
          <SampleQuestion />
        </div>
        <DiscordNotes open={setMeeting} anchor={anchor} />
      </main>
      {meeting && (
        <SampleDialog
          meeting={meeting}
          open={setMeeting}
          close={() => setMeeting(null)}
        />
      )}
    </div>
  );
}
