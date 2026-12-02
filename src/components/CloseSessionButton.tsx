/**
 * The card's close pill, next to the status badge. It asks in place: the first click turns it into
 * "Close?", the second ends the session and closes its terminal.
 */
export function CloseSessionButton({
  asked,
  busy,
  onAsk,
  onConfirm,
}: {
  asked: boolean;
  /** The session is working: closing stops it mid-task. */
  busy: boolean;
  onAsk: (e: React.MouseEvent) => void;
  onConfirm: (e: React.MouseEvent) => void;
}) {
  const tip = asked
    ? `${busy ? "Still working: end it" : "End the session"} and close its terminal? Click again to close.`
    : "Close the session and its terminal";
  return (
    <button
      type="button"
      aria-label={asked ? "Confirm close" : "Close session"}
      onClick={asked ? onConfirm : onAsk}
      className={`has-tooltip cursor-pointer inline-flex items-center justify-center gap-1 h-[22px] rounded-full text-[10px] font-semibold uppercase tracking-wider transition-all duration-150 ${
        asked
          ? "px-2.5 text-red-300 bg-red-500/15 hover:bg-red-500/25"
          : "w-[22px] text-zinc-600 bg-white/4 hover:text-red-300 hover:bg-red-500/12"
      }`}
      data-tip={tip}
    >
      <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
      </svg>
      {asked && (busy ? "Close anyway?" : "Close?")}
    </button>
  );
}
