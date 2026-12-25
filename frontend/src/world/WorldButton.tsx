import { UserRoundSearch } from 'lucide-react';
import type { Ref } from 'react';
import './WorldButton.css';

export default function WorldButton({
  open,
  onClick,
  ref,
}: {
  open: boolean;
  onClick: () => void;
  ref: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      className="world-button"
      ref={ref}
      type="button"
      aria-label="INFLIX World"
      title={open ? 'Close World' : 'INFLIX World'}
      aria-pressed={open}
      onClick={onClick}
    >
      <UserRoundSearch aria-hidden="true" strokeWidth={1.9} />
    </button>
  );
}
