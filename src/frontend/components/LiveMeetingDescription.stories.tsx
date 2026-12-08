import type { Meta, StoryObj } from "@storybook/react-vite";
import { LiveMeetingDescription } from "./LiveMeetingDescription";

const meta = {
  title: "Meetings/LiveMeetingDescription",
  tags: ["live-description"],
  component: LiveMeetingDescription,
  args: {
    preview: {
      sentence:
        "The team picked Oak Lift as the accessible entrance and is checking the revised opening map.",
      throughSeconds: 1794,
    },
  },
} satisfies Meta<typeof LiveMeetingDescription>;

export default meta;
export const Default: StoryObj<typeof meta> = {};
