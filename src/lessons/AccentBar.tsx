import type { RefObject } from "react";
import { accentsFor } from "../../convex/lib/languages";

// Buttons for the learned language's accented letters, inserted at the
// cursor of a typed-answer input. Nothing for languages without accents.
export function AccentBar({
  lang,
  inputRef,
  value,
  onChange,
  disabled,
}: {
  lang: string;
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const letters = accentsFor(lang);
  if (letters.length === 0) return null;

  const insert = (letter: string) => {
    const input = inputRef.current;
    const start = input?.selectionStart ?? value.length;
    const end = input?.selectionEnd ?? start;
    onChange(value.slice(0, start) + letter + value.slice(end));
    requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(start + letter.length, start + letter.length);
    });
  };

  return (
    <div className="flex flex-wrap gap-1">
      {letters.map((letter) => (
        <button
          key={letter}
          type="button"
          disabled={disabled}
          // Keep the focus (and the phone keyboard) in the input.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => insert(letter)}
          className="h-9 min-w-9 rounded-md border border-gray-200 bg-white px-2 text-base text-gray-800 hover:border-gray-900 disabled:opacity-40"
        >
          {letter}
        </button>
      ))}
    </div>
  );
}
