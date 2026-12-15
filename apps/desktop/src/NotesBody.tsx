import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

export function NoteExcerpt({ text }: { text: string }) {
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      skipHtml
      allowedElements={[]}
      unwrapDisallowed
    >
      {text}
    </Markdown>
  );
}

const previewHeadings: Components = {
  h2: ({ node, children }) => (
    <h2 data-note-start={node?.position?.start.offset}>{children}</h2>
  ),
};

export function NotesBody({
  text,
  markSections = false,
  link,
}: {
  text: string;
  markSections?: boolean;
  link?: Components["a"];
}) {
  return (
    <div className="markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        disallowedElements={["img", "iframe", "video", "audio", "source"]}
        components={{
          ...(markSections ? previewHeadings : {}),
          a: link ?? (({ children }) => <span>{children}</span>),
          input: ({ checked }) => (
            <input
              aria-label="Task"
              type="checkbox"
              checked={checked}
              disabled
            />
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
