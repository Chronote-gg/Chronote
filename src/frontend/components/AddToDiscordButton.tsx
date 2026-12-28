import { Button, type ButtonProps } from "@mantine/core";
import { IconArrowRight, IconBrandDiscordFilled } from "@tabler/icons-react";
import { track } from "../services/analytics";
import { buildInstallUrl } from "../utils/discordInvite";

type AddToDiscordButtonProps = {
  /** Where on the page the click came from, recorded with the event. */
  location: "hero" | "footer-cta";
  size?: ButtonProps["size"];
  testId?: string;
  className?: string;
};

export function AddToDiscordButton({
  location,
  size = "lg",
  testId,
  className,
}: AddToDiscordButtonProps) {
  return (
    <Button
      component="a"
      className={className}
      href={buildInstallUrl({ ctaLocation: location })}
      size={size}
      radius="md"
      fw={600}
      data-testid={testId}
      leftSection={
        location === "hero" ? <IconBrandDiscordFilled size={24} /> : undefined
      }
      rightSection={
        location === "hero" ? undefined : <IconArrowRight size={18} />
      }
      onClick={() => track("add_to_discord_clicked", { location })}
    >
      Add to Discord
    </Button>
  );
}

export default AddToDiscordButton;
