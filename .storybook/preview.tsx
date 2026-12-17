import type { Preview } from "@storybook/react";
import { MantineProvider } from "@mantine/core";
import { Notifications } from "@mantine/notifications";
import { theme, cssVariablesResolver } from "../src/frontend/theme";
import "../src/frontend/index.css";

const preview: Preview = {
  decorators: [
    (Story) => (
      <MantineProvider
        theme={theme}
        cssVariablesResolver={cssVariablesResolver}
        defaultColorScheme="dark"
      >
        <Story />
        <Notifications position="top-right" />
      </MantineProvider>
    ),
  ],
};

export default preview;
