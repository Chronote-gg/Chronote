import { ActionIcon, Menu } from "@mantine/core";
import { IconDownload } from "@tabler/icons-react";

type AskExportMenuProps = {
  disabled: boolean;
  onExport: (format: "json" | "text") => void;
};

export function AskExportMenu({ disabled, onExport }: AskExportMenuProps) {
  return (
    <Menu withinPortal={false}>
      <Menu.Target>
        <ActionIcon
          color="gray"
          title="Export"
          aria-label="Export"
          size="lg"
          variant="subtle"
          disabled={disabled}
          data-testid="ask-export"
        >
          <IconDownload size={17} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item onClick={() => onExport("json")}>Export JSON</Menu.Item>
        <Menu.Item onClick={() => onExport("text")}>Export text</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
