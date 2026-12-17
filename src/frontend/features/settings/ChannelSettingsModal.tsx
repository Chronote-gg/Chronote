import { VoiceChannelReadersPanel } from "../meetingAccess/VoiceChannelReadersPanel";
import {
  Alert,
  Button,
  Group,
  Modal,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { IconAlertTriangle, IconRefresh } from "@tabler/icons-react";
import FormSelect from "../../components/FormSelect";
import { uiOverlays } from "../../uiTokens";
import { formatChannelLabel } from "../../utils/settingsChannels";
import { ChannelNotesDestinationSelect } from "./ChannelNotesDestinationSelect";
import type { ChannelEditor, OverrideMode } from "./useChannelEditor";

function ChannelModeControl({
  label,
  value,
  onChange,
  description = "Use default to inherit the server-wide setting.",
}: {
  label: string;
  value: OverrideMode;
  onChange: (mode: OverrideMode) => void;
  description?: string;
}) {
  return (
    <Stack gap={6}>
      <Text size="sm" fw={600}>
        {label}
      </Text>
      <SegmentedControl<OverrideMode>
        value={value}
        onChange={onChange}
        data={[
          { label: "Use default", value: "inherit" },
          { label: "On", value: "on" },
          { label: "Off", value: "off" },
        ]}
        fullWidth
      />
      <Text size="xs" c="dimmed">
        {description}
      </Text>
    </Stack>
  );
}

function ChannelVoiceField({ editor }: { editor: ChannelEditor }) {
  const { editingChannelId, channelVoiceChannelId, setChannelVoiceChannelId } =
    editor;
  const { voiceChannelMap, availableVoiceChannels } = editor.channels;
  return editingChannelId ? (
    <Stack gap={6}>
      <Text size="sm" fw={600}>
        Voice channel
      </Text>
      <Text fw={600}>
        {channelVoiceChannelId
          ? (voiceChannelMap.get(channelVoiceChannelId) ?? "Unknown channel")
          : "Unknown channel"}
      </Text>
      <Text size="xs" c="dimmed">
        Channel is fixed for this override.
      </Text>
    </Stack>
  ) : (
    <FormSelect
      label="Voice channel"
      placeholder={editor.loading ? "Loading..." : "Select voice channel"}
      data={availableVoiceChannels.map((channel) => ({
        value: channel.value,
        label: formatChannelLabel(channel),
      }))}
      value={channelVoiceChannelId}
      onChange={setChannelVoiceChannelId}
    />
  );
}

export function ChannelSettingsModal({ editor }: { editor: ChannelEditor }) {
  const {
    voiceMissingPermissions,
    textMissingPermissions,
    unavailableNotesChannel,
    missingStatusChannel,
    channelSaveDisabled,
  } = editor.access;
  const {
    recordAllEnabled,
    defaultNotesChannelId,
    defaultNotesLabel,
    textChannels,
  } = editor.channels;
  return (
    <Modal
      opened={editor.channelModalOpen}
      onClose={editor.close}
      title={
        editor.editingChannelId
          ? "Edit channel settings"
          : "Add channel settings"
      }
      overlayProps={uiOverlays.modal}
      size="lg"
      data-testid="settings-channel-modal"
    >
      <Stack gap="sm">
        <ChannelVoiceField editor={editor} />
        {editor.channelVoiceChannelId && editor.selectedGuildId ? (
          <VoiceChannelReadersPanel
            key={editor.channelVoiceChannelId}
            channelId={editor.channelVoiceChannelId}
            serverId={editor.selectedGuildId}
          />
        ) : null}
        {voiceMissingPermissions.length > 0 ? (
          <Alert
            icon={<IconAlertTriangle size={16} />}
            color="red"
            variant="light"
          >
            Bot needs access to join this channel (
            {voiceMissingPermissions.join(", ")}). Update channel permissions
            then refresh.
          </Alert>
        ) : null}
        <Switch
          label="Auto-record this channel"
          checked={editor.channelAutoRecord}
          onChange={(event) =>
            editor.setChannelAutoRecord(event.currentTarget.checked)
          }
        />
        {recordAllEnabled && !editor.channelAutoRecord ? (
          <Alert
            icon={<IconAlertTriangle size={16} />}
            color="yellow"
            variant="light"
          >
            Record-all is enabled. Disabling auto-record here will still fall
            back to the global setting.
          </Alert>
        ) : null}
        <ChannelNotesDestinationSelect
          value={editor.channelTextChannelId}
          onChange={editor.setChannelTextChannelId}
          defaultChannelId={defaultNotesChannelId}
          defaultLabel={defaultNotesLabel}
          channels={textChannels}
          loading={editor.loading}
        />
        {unavailableNotesChannel ? (
          <Text size="sm" c="red">
            Unavailable notes channel. Choose an available channel or reset to
            the server default.
          </Text>
        ) : null}
        {missingStatusChannel ? (
          <Text size="sm" c="red">
            Select a notes channel or set a default notes channel first.
          </Text>
        ) : null}
        {textMissingPermissions.length > 0 ? (
          <Alert
            icon={<IconAlertTriangle size={16} />}
            color="red"
            variant="light"
          >
            Bot needs access to post status and notes (
            {textMissingPermissions.join(", ")}).
          </Alert>
        ) : null}
        {editor.channelAutoRecord ? (
          <TextInput
            label="Tags"
            placeholder="campaign, recap"
            value={editor.channelTags}
            onChange={(event) =>
              editor.setChannelTags(event.currentTarget.value)
            }
          />
        ) : null}
        <ChannelModeControl
          label="Live voice responder"
          value={editor.channelLiveVoiceMode}
          onChange={editor.setChannelLiveVoiceMode}
        />
        <ChannelModeControl
          label="Live voice commands"
          value={editor.channelLiveVoiceCommandsMode}
          onChange={editor.setChannelLiveVoiceCommandsMode}
        />
        <ChannelModeControl
          label="Chat-to-speech"
          value={editor.channelChatTtsMode}
          onChange={editor.setChannelChatTtsMode}
        />
        <ChannelModeControl
          label="TTS-only auto-start"
          value={editor.channelChatTtsTtsOnlyMode}
          onChange={editor.setChannelChatTtsTtsOnlyMode}
          description="Allows chat TTS to join this voice channel without recording or transcribing."
        />
        <Textarea
          label="Channel context"
          minRows={4}
          placeholder="Optional instructions for meetings recorded in this channel"
          value={editor.channelContext}
          onChange={(event) =>
            editor.setChannelContext(event.currentTarget.value)
          }
        />
        {editor.channelSaveError ? (
          <Alert color="red">{editor.channelSaveError}</Alert>
        ) : null}
        <Group justify="space-between" align="center">
          {voiceMissingPermissions.length > 0 ||
          textMissingPermissions.length > 0 ? (
            <Button
              variant="subtle"
              leftSection={<IconRefresh size={16} />}
              onClick={editor.refresh}
              loading={editor.refreshing}
              disabled={editor.channelBusy}
              data-testid="settings-recheck-bot"
            >
              Recheck bot access
            </Button>
          ) : (
            <span />
          )}
          <Group gap="sm">
            <Button variant="default" onClick={editor.close}>
              Cancel
            </Button>
            <Button
              onClick={editor.handleSaveChannel}
              disabled={channelSaveDisabled}
              loading={editor.channelBusy}
              data-testid="settings-save-channel"
            >
              Save channel
            </Button>
          </Group>
        </Group>
      </Stack>
    </Modal>
  );
}
