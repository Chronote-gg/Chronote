import { useEffect, type ComponentProps } from "react";
import AuthBanner from "../../components/AuthBanner";
import PageHeader from "../../components/PageHeader";
import { PublicShareLayout } from "../../layouts/PublicShareLayout";
import { PublicAskBody } from "./PublicAskBody";

export type PublicAskViewProps = ComponentProps<typeof PublicAskBody>;

export function PublicAskView(props: PublicAskViewProps) {
  const { conversation, messages, highlightedMessageId } = props;

  useEffect(() => {
    if (!highlightedMessageId) return;
    const target = document.querySelector(
      `[data-message-id="${highlightedMessageId}"]`,
    );
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [highlightedMessageId, messages.length]);

  return (
    <PublicShareLayout
      isLoading={props.isLoading}
      header={
        <>
          <PageHeader
            title={conversation?.title ?? "Shared Ask"}
            description="Read-only thread shared from Chronote."
          />
          <AuthBanner message="Connect to ask Chronote about your own meetings." />
        </>
      }
    >
      <PublicAskBody {...props} />
    </PublicShareLayout>
  );
}
