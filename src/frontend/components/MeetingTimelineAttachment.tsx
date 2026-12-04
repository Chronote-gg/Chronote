import { useState } from "react";
import { Anchor, Group, Image, Stack, Text } from "@mantine/core";
import { IconFileDownload } from "@tabler/icons-react";
import type { ChatAttachment } from "../../types/chat";
import { formatBytes } from "../../utils/formatBytes";
import classes from "./MeetingTimeline.module.css";

const inlineImageTypes = new Set([
  "image/avif",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

function availableAttachmentUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return undefined;
    const expiry = url.searchParams.get("ex");
    if (isDiscordAttachment(url) && expiry && /^[a-f\d]+$/i.test(expiry)) {
      if (Number.parseInt(expiry, 16) * 1000 <= Date.now()) return undefined;
    }
    return url;
  } catch {
    return undefined;
  }
}

const isDiscordAttachment = (url: URL) =>
  (url.hostname === "cdn.discordapp.com" ||
    url.hostname === "media.discordapp.net") &&
  url.pathname.startsWith("/attachments/");

export function MeetingTimelineAttachment({
  attachment,
  inlinePreview,
}: {
  attachment: ChatAttachment;
  inlinePreview: boolean;
}) {
  const [failedUrl, setFailedUrl] = useState<string>();
  const url = availableAttachmentUrl(attachment.url);
  if (!url) {
    return (
      <Text size="xs" c="dimmed" className={classes.filename}>
        {attachment.name} · Attachment unavailable
      </Text>
    );
  }
  const contentType = attachment.contentType?.split(";")[0].toLowerCase();
  const preview =
    inlinePreview &&
    !attachment.ephemeral &&
    !attachment.name.startsWith("SPOILER_") &&
    isDiscordAttachment(url) &&
    inlineImageTypes.has(contentType ?? "") &&
    failedUrl !== url.href;

  return (
    <Anchor
      href={url.href}
      target="_blank"
      rel="noopener noreferrer"
      className={preview ? classes.imageAttachment : classes.fileAttachment}
      aria-label={preview ? `Open image: ${attachment.name}` : undefined}
    >
      {preview ? (
        <Stack gap={4}>
          <Image
            className={classes.preview}
            src={url.href}
            alt={attachment.description || attachment.name}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setFailedUrl(url.href)}
          />
          <Text size="xs" className={classes.filename}>
            {attachment.name}
          </Text>
        </Stack>
      ) : (
        <Group gap="xs" wrap="nowrap">
          <IconFileDownload size={18} aria-hidden="true" />
          <Stack gap={0}>
            <Text size="sm" className={classes.filename}>
              {attachment.name}
            </Text>
            <Text size="xs" c="dimmed">
              {formatBytes(attachment.size)}
            </Text>
          </Stack>
        </Group>
      )}
    </Anchor>
  );
}
