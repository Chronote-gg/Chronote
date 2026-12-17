import { Button, type ButtonProps } from "@mantine/core";
import { IconArrowRight } from "@tabler/icons-react";
import { uiControls } from "../uiTokens";
import { track } from "../services/analytics";
import { buildInstallUrl } from "../utils/discordInvite";

type AddToDiscordButtonProps = {
  /** Where on the page the click came from, recorded with the event. */
  location: "hero" | "footer-cta";
  size?: ButtonProps["size"];
  testId?: string;
};

export function AddToDiscordButton({
  location,
  size = "lg",
  testId,
}: AddToDiscordButtonProps) {
  return (
    <Button
      component="a"
      href={buildInstallUrl({ ctaLocation: location })}
      size={size}
      data-testid={testId}
      rightSection={<IconArrowRight style={uiControls.icon} />}
      onClick={() => track("add_to_discord_clicked", { location })}
    >
      Add to Discord
    </Button>
  );
}

export default AddToDiscordButton;
