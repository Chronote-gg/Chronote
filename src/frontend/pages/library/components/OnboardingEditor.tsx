import { useEffect, useState } from "react";
import {
  Alert,
  Button,
  Group,
  Modal,
  Select,
  Stack,
  Text,
  Textarea,
} from "@mantine/core";
import { CONFIG_KEYS } from "../../../../config/keys";
import { TRANSCRIPTION_LANGUAGES } from "../../../../config/transcriptionLanguage";
import { useAuthNavigationBlocker } from "../../../hooks/useAuthNavigationBlocker";
import {
  trackOnboarding,
  type OnboardingEntry,
  type SetupField,
} from "../../../services/onboardingAnalytics";
import { trpc } from "../../../services/trpc";

type EditorProps = {
  field: SetupField;
  serverId: string;
  serverName: string;
  entry: OnboardingEntry;
  onClose: () => void;
  onSaved: (message: string) => void;
};

const names = new Intl.DisplayNames(["en"], { type: "language" });
const languages = TRANSCRIPTION_LANGUAGES.map((value) => {
  if (value === "auto") return { value, label: "Auto" };
  const name = names.of(value) ?? value;
  const native = new Intl.DisplayNames([value], { type: "language" }).of(value);
  return {
    value,
    label:
      !native || name.toLowerCase() === native.toLowerCase()
        ? name
        : name + " (" + native + ")",
  };
});
const titles = { language: "Spoken language", context: "Server context" };

function FieldInput({
  field,
  value,
  onChange,
  disabled,
}: {
  field: SetupField;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  if (field === "language") {
    return (
      <Select
        label="Language for new recordings"
        description="Leave this on Auto if you switch languages. If everyone speaks the same language, choose it to help Chronote catch short phrases."
        data={languages}
        searchable
        allowDeselect={false}
        nothingFoundMessage="No matching languages"
        comboboxProps={{ withinPortal: false }}
        value={value}
        disabled={disabled}
        onChange={(next) => {
          if (next) onChange(next);
        }}
      />
    );
  }
  return (
    <Textarea
      label="What does your group do?"
      description="A sentence or two about your work helps Chronote write more useful summaries. Include only background that belongs in any meeting on this server."
      minRows={4}
      maxRows={8}
      autosize
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.currentTarget.value)}
    />
  );
}

function useOnboardingEditor(props: EditorProps) {
  const { field, serverId, entry, onSaved } = props;
  const input = { serverId, field };
  // Discard the control's cached value on close. Another admin may have
  // edited it through Settings or Discord since the last visit.
  const current = trpc.config.onboarding.useQuery(input, {
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const utils = trpc.useUtils();
  const set = trpc.config.setServerOverride.useMutation();
  const clear = trpc.config.clearServerOverride.useMutation();
  const [draft, setDraft] = useState<string>();
  const [failed, setFailed] = useState(false);
  const saving = set.isPending || clear.isPending;
  const original = current.data?.value;
  const value = draft ?? original ?? "";
  const dirty = original !== undefined && value.trim() !== original;
  useAuthNavigationBlocker(dirty || saving);
  useEffect(() => {
    if (current.isError)
      trackOnboarding(
        { entry, serverId },
        { action: "load_failed", setting: field },
      );
  }, [current.isError, entry, serverId, field]);

  async function save() {
    if (!dirty || saving || current.isError) return;
    const key =
      field === "language"
        ? CONFIG_KEYS.transcription.language
        : CONFIG_KEYS.context.instructions;
    const next = value.trim();
    setFailed(false);
    try {
      if (field === "context" && !next)
        await clear.mutateAsync({ serverId, key });
      else await set.mutateAsync({ serverId, key, value: next });
    } catch {
      setFailed(true);
      trackOnboarding(
        { entry, serverId },
        { action: "save_failed", setting: field },
      );
      return;
    }
    void utils.config.server.invalidate({ serverId });
    void utils.context.get.invalidate({ serverId });
    trackOnboarding({ entry, serverId }, { action: "saved", setting: field });
    onSaved(
      !next
        ? "Server context cleared."
        : titles[field] + " saved for new meetings.",
    );
  }

  return {
    current,
    saving,
    dirty,
    value,
    failed,
    save,
    change(next: string) {
      setDraft(next);
      setFailed(false);
    },
  };
}

export default function OnboardingEditor(props: EditorProps) {
  const { field, onClose } = props;
  const { current, saving, dirty, value, failed, save, change } =
    useOnboardingEditor(props);
  return (
    <Modal
      opened
      onClose={saving ? () => {} : onClose}
      title={titles[field]}
      withCloseButton={!saving}
      closeOnClickOutside={!dirty && !saving}
      closeOnEscape={!saving}
      centered
    >
      <Stack className="ph-no-capture ph-mask">
        <Text size="sm" c="dimmed" style={{ overflowWrap: "anywhere" }}>
          {props.serverName}
        </Text>
        {current.isError ? (
          <Alert color="orange" role="alert">
            Couldn’t load this setting. Check your server access or try again.
            <Button variant="subtle" onClick={() => void current.refetch()}>
              Try again
            </Button>
          </Alert>
        ) : current.isFetching || current.data?.value === undefined ? (
          <Text role="status" size="sm">
            Loading current setting…
          </Text>
        ) : (
          <>
            <FieldInput
              field={field}
              value={value}
              disabled={saving}
              onChange={change}
            />
            {failed ? (
              <Text role="alert" size="sm" c="red">
                Couldn’t confirm the change. Check your connection and try
                again.
              </Text>
            ) : null}
            <Group justify="flex-end">
              <Button variant="subtle" disabled={saving} onClick={onClose}>
                Cancel
              </Button>
              <Button
                disabled={!dirty}
                loading={saving}
                onClick={() => void save()}
              >
                {field === "context" && dirty && !value.trim()
                  ? "Clear context"
                  : "Save"}
              </Button>
            </Group>
          </>
        )}
      </Stack>
    </Modal>
  );
}
