import Markdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

// Markdown in study text (lesson note bodies, item explanations). GFM for bare
// URLs, lists and tables; remark-breaks keeps single newlines as line breaks
// (lyrics, line-by-line translations). Raw HTML is not rendered and unsafe
// link protocols are dropped by react-markdown.

const components: Components = {
  p: ({ children }) => <p>{children}</p>,
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="break-words text-blue-600 underline hover:text-blue-800"
    >
      {children}
    </a>
  ),
  strong: ({ children }) => <strong className="font-semibold text-gray-900">{children}</strong>,
  em: ({ children }) => <em>{children}</em>,
  ul: ({ children }) => <ul className="list-disc space-y-1 pl-5">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal space-y-1 pl-5">{children}</ol>,
  h1: ({ children }) => <p className="font-semibold text-gray-900">{children}</p>,
  h2: ({ children }) => <p className="font-semibold text-gray-900">{children}</p>,
  h3: ({ children }) => <p className="font-semibold text-gray-900">{children}</p>,
  h4: ({ children }) => <p className="font-semibold text-gray-900">{children}</p>,
  blockquote: ({ children }) => (
    <blockquote className="space-y-2 border-l-2 border-gray-300 pl-3 text-gray-600">{children}</blockquote>
  ),
  code: ({ children }) => <code className="rounded bg-gray-100 px-1 font-mono text-[0.9em]">{children}</code>,
  hr: () => <hr className="border-gray-200" />,
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="text-left text-sm">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border-b border-gray-200 px-2 py-1 font-semibold">{children}</th>,
  td: ({ children }) => <td className="border-b border-gray-100 px-2 py-1">{children}</td>,
  img: () => null,
};

export function StudyText({ text, className = "" }: { text: string; className?: string }) {
  return (
    <div className={`space-y-2 break-words ${className}`}>
      <Markdown remarkPlugins={[remarkGfm, remarkBreaks]} components={components}>
        {text}
      </Markdown>
    </div>
  );
}
